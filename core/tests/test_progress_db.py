"""
«Продолжить с m:ss» на настоящей базе: дальняя точка серии (seconds) не уменьшается, last_seconds — где человек
остановился в последний раз, а у строки без last_seconds (записанной до миграции) вместо него — seconds. Досмотр
серии N отмечает 1…N−1 частями по 1000 серий, один раз — при первом досмотре.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Пишет в базу, поэтому по умолчанию пропускается: идёт только при AV_TESTS_DB=1 и только на базе этой машины, иначе
отказ. Человек — временный аккаунт (core/tests/temp_account.py); всё удаляется вместе с ним. Нужна миграция
core/migrations/2026-11-05_progress_last_seconds.sql.
"""
import os
import unittest
from datetime import timedelta

from core.classes.clock import utc_now
from core.classes.db import connect
from core.config import config, env
from core.functions import progress
from core.tests.temp_account import TempAccount
from core.tests.test_lists_sweep_db import _local

MAL = 52991
LONG = 21  # тайтл на 1000+ серий
OLD_ROW = ("INSERT INTO aviev_episode_progress (user_id, mal_id, episode_num, seconds, duration, updated_at) "
           "VALUES (%s, %s, %s, %s, %s, %s)")


class Counted:
    """Настоящее соединение; SQL каждого execute его курсоров — в sql, одной строкой."""

    def __init__(self, conn):
        self.conn, self.sql = conn, []

    def cursor(self):
        return _Cursor(self.conn.cursor(), self.sql)

    def __getattr__(self, name):
        return getattr(self.conn, name)


class _Cursor:
    def __init__(self, cur, log):
        self.cur, self.log = cur, log

    def execute(self, sql, params=None):
        self.log.append(" ".join(sql.split()))
        return self.cur.execute(sql, params)

    def __getattr__(self, name):
        return getattr(self.cur, name)


def marks(sql: list[str]) -> list[int]:
    """Запросы отметки серий до досмотренной (без last_seconds) — числом строк VALUES в каждом."""
    return [s.count("(%s, %s, %s, %s, %s, %s)") for s in sql
            if s.startswith("INSERT INTO aviev_episode_progress") and "last_seconds" not in s]


class LastSecondsOnTheDatabase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if os.environ.get("AV_TESTS_DB") != "1":
            raise unittest.SkipTest("пишет в базу: только с AV_TESTS_DB=1 (core/tests/README.md)")
        env.load()
        host = config.db_settings()["host"]
        if not _local(host):
            raise RuntimeError(f"AV_TESTS_DB=1, но база не на этой машине ({host}) — отказ")
        cls.stamp = utc_now().replace(microsecond=0)
        # Серия 2 — строка, записанная до миграции: без last_seconds; серия 3 длинного тайтла длиннее серии, что
        # досмотрят: 2000 с против 1440
        old = [(MAL, 2, 600, 1440, cls.stamp), (LONG, 3, 300, 2000, cls.stamp - timedelta(days=1))]
        cls.account = TempAccount([(OLD_ROW, old)], handle="asoplay-guard-resume")
        cls.enterClassContext(cls.account)
        cls.uid = cls.account.user_id

    def test_the_furthest_point_stays_and_last_seconds_is_where_the_viewer_stopped(self):
        with connect() as conn:
            progress.upsert_episode_progress(conn, self.uid, MAL, 1, 800, 1440)
            progress.upsert_episode_progress(conn, self.uid, MAL, 1, 300, 1440)  # отмотал назад и ушёл
            conn.commit()
        with connect() as conn:
            rows = {r["episode_num"]: r for r in progress.progress_rows_for_title(conn, self.uid, MAL)}
        self.assertEqual((rows[1]["seconds"], rows[1]["last_seconds"]), (800, 300))
        self.assertEqual((rows[2]["seconds"], rows[2]["last_seconds"]), (600, 600))  # старая строка — дальняя точка

    def test_a_first_finished_episode_marks_the_ones_before_it_in_parts_of_1000_and_later_saves_do_not(self):
        later = self.stamp + timedelta(minutes=1)
        with connect() as raw:
            first, again = Counted(raw), Counted(raw)
            progress.upsert_episode_progress(first, self.uid, LONG, 1201, 1430, 1440, updated_at=self.stamp)
            progress.upsert_episode_progress(again, self.uid, LONG, 1201, 1435, 1440, updated_at=later)
            raw.commit()
        self.assertEqual(marks(first.sql), [1000, 200])
        self.assertEqual(marks(again.sql), [])  # вторая запись у конца серий до неё не трогает
        with connect() as raw:
            rows = {r["episode_num"]: r for r in progress.progress_rows_for_title(raw, self.uid, LONG)}
        self.assertEqual(sorted(rows), list(range(1, 1202)))
        marked = {ep: (r["seconds"], r["duration"], r["updated_at"]) for ep, r in rows.items() if ep < 1201}
        expected = {ep: (1440, 1440, self.stamp.isoformat()) for ep in range(1, 1201)}
        expected[3] = (2000, 2000, self.stamp.isoformat())  # досмотрена по своей длительности
        self.assertEqual(marked, expected)
        self.assertEqual((rows[1201]["seconds"], rows[1201]["last_seconds"]), (1435, 1435))


if __name__ == "__main__":
    unittest.main()
