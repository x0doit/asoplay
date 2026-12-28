"""
Общее для частей разделов стирания: поддельная база, в журнал которой идут и COMMIT с ROLLBACK, поддельная соцсеть
(её вызовы — в тот же журнал), ожидаемые запросы прохода и одного человека; для расписания — итог прохода, ожидание
потока и флаги как после startup().

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import time
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from core.classes import as_api
from core.config import config
from core.functions import erasure_schedule, erasures, video_reports
from core.tests.as_events.lib import FakeConn
from core.tests.thread_waits import WAIT

NOW = datetime(2026, 11, 24, 5, 0)
PEOPLE = {r: 999999900 + r for r in (39, 41, 42, 43)}  # запись стирания → человек (таких id нет)
TABLES = ["aviev_user_lists", "aviev_title_ratings", "aviev_watch_history", "aviev_episode_progress", "aviev_favorites",
          "aviev_dub_prefs", "aviev_account_settings", "aviev_privacy", "aviev_activity", "aviev_import_marks",
          "aviev_as_events", "aviev_as_sessions", "aviev_sessions", "aviev_skip_fixes"]
LOCK = ("asoplay:erasures",)
RELEASE = [("SELECT RELEASE_LOCK(%s)", LOCK)]


def page(*records):
    """Ответ /clients/erasures: записи в том порядке, в каком даны."""
    return {"items": [{"id": r, "user_id": PEOPLE[r], "erased": 1827000000} for r in records]}


def ask(after, limit=500):
    return ("AS GET", (f"/clients/erasures?after={after}&limit={limit}",))


def start(after=40, limit=500):
    """Начало прохода: замок, курсор, первая страница."""
    return [("SELECT GET_LOCK(%s, 0)", LOCK), ("SELECT `value` FROM `aviev_cursors` WHERE `name` = %s", ("erasures",)),
            ask(after, limit)]


def check(*records):
    """Сверка страницы: одним GET /users?ids= — люди этих записей, по порядку записей."""
    return ("AS GET", ("/users?ids=" + ",".join(str(PEOPLE[r]) for r in records),))


def stub(uid):
    """Заглушка стёртого насовсем в ответе GET /users (§18; core/api/present/02-people-pages.php соцсети)."""
    return {"id": uid, "first_name": "DELETED", "deactivated": "deleted", "deleted": False}


def person(record, cursor=True):
    """Стирание одного человека до COMMIT; cursor — курсор в той же транзакции."""
    uid = PEOPLE[record]
    out = [("SELECT `token` FROM `aviev_sessions` WHERE `user_id` = %s AND `revoked` = 0 AND (`last_seen_at` IS"
            " NULL OR `last_seen_at` >= %s)", (uid, NOW - timedelta(days=config.SESSION_TTL_DAYS)))]
    out += [(f"DELETE FROM `{table}` WHERE `user_id` = %s", (uid,)) for table in TABLES]
    out.append(("UPDATE `aviev_reports` SET `user_id` = NULL WHERE `user_id` = %s", (uid,)))
    if cursor:
        out.append(("INSERT INTO `aviev_cursors` (`name`, `value`, `updated_at`) VALUES (%s, %s, %s) ON DUPLICATE KEY"
                    " UPDATE `value` = GREATEST(`value`, VALUES(`value`)), `updated_at` = VALUES(`updated_at`)",
                    ("erasures", record, NOW)))
    return out + [("COMMIT", ())]


class Conn(FakeConn):
    """Поддельная база: в журнале запросов и COMMIT с ROLLBACK."""

    def commit(self):
        super().commit()
        self.sql.append(("COMMIT", ()))

    def rollback(self):
        super().rollback()
        self.sql.append(("ROLLBACK", ()))


class Base(unittest.TestCase):
    def setUp(self):
        self.cursor, self.locked, self.fail_on, self.stop_at, self.live, self.reports = 40, 1, None, None, {}, 1
        self.pages, self.users = [page(42, 41)], {}  # записи не по порядку; users — свой ответ GET /users о человеке
        self.conn = Conn(self.answer)
        erasures._stop.clear()
        self.addCleanup(erasures._stop.clear)
        self.enterContext(patch.object(erasures, "connect", return_value=self.conn))
        self.enterContext(patch.object(erasures, "utc_now", return_value=NOW))
        self.enterContext(patch.object(as_api, "call", side_effect=self.social))
        self.announce = self.enterContext(patch.object(video_reports, "announce"))

    def answer(self, sql, params):
        if sql.startswith("SELECT GET_LOCK"):
            return [(self.locked,)], 1
        if sql.startswith("SELECT `value`"):
            return [(self.cursor,)], 1
        if sql.startswith("SELECT `token`"):
            return [(token,) for token in self.live.get(params[0], [])], 1
        if sql.startswith("DELETE") and params[0] == self.fail_on:
            raise RuntimeError("deadlock")
        if sql.startswith("INSERT INTO `aviev_cursors`") and params[1] == self.stop_at:
            erasures._stop.set()  # остановка сервера посреди транзакции человека: она дойдёт до commit
        return [], 2 if sql.startswith("DELETE") else self.reports if sql.startswith("UPDATE") else 1

    def social(self, method, path, **_):
        self.conn.sql.append((f"AS {method}", (path,)))
        if path.startswith("/users?ids="):  # по умолчанию все — заглушки стёртых; None — человека в ответе нет
            uids = [int(u) for u in path.split("=", 1)[1].split(",")]
            answer = self.users.get("all") or {"items": [p for p in (self.users.get(u, stub(u)) for u in uids) if p]}
        else:
            answer = self.pages.pop(0) if self.pages else page()
        if isinstance(answer, Exception):
            raise answer
        return answer

    def logged(self, run):
        """Итог run() и весь журнал за него (корневой логгер); id людей в журнале не бывает."""
        with self.assertLogs(level="DEBUG") as logs:
            result = run()
        text = "\n".join(logs.output)
        self.assertNotIn("9999999", text)
        return result, text


DONE = {"people": 0, "rows": {}, "cursor": (40, 40), "complete": True}  # итог прохода, дошедшего до конца


def wait_until(check, seconds=WAIT):
    """Ждать, пока check() не станет правдой: проход идёт в своём потоке."""
    deadline = time.monotonic() + seconds
    while not check():
        if time.monotonic() > deadline:
            raise AssertionError("не дождались")
        time.sleep(0.01)


class Started(unittest.TestCase):
    """Расписание как после startup(): поводы берутся; флаги — назад после проверки."""

    def setUp(self):
        erasure_schedule._started.set()
        for cleanup in (erasure_schedule._started.clear, erasure_schedule._again.clear, erasures._stop.clear):
            self.addCleanup(cleanup)
