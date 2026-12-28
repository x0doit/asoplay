"""
Серия за день — одно действие (владелец, 20.04): начал и продолжил ту же серию в тот же день — в ленте и в графике одно
«Начал просмотр»; продолжил на другой день — «Продолжил просмотр»; следующая серия — ещё одно действие.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запросы ленты и графика (core/functions/activity_feed.py) — настоящие, база — SQLite в памяти: «%s» — «?», REGEXP —
функция Python, даты — адаптерами sqlite3. Живой базы нет.
"""
import re
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import date, datetime
from unittest.mock import patch

from core.functions import activity_feed

USER, MAL = 7, 5114
NOW = datetime(2026, 12, 15, 12, 0)
ROWS = [  # день, событие, серия, время
    ("2026-12-14", "watch_start", 1, "10:00"), ("2026-12-14", "watch_continue", 1, "10:01"),  # начал и продолжил
    ("2026-12-15", "watch_continue", 1, "09:00"),  # продолжил на другой день
    ("2026-12-15", "watch_start", 2, "09:30"), ("2026-12-15", "watch_continue", 2, "09:31"),  # следующая серия
]

sqlite3.register_adapter(date, date.isoformat)
sqlite3.register_adapter(datetime, lambda value: value.isoformat(" "))
sqlite3.register_converter("DATE", lambda raw: date.fromisoformat(raw.decode()))
sqlite3.register_converter("DATETIME", lambda raw: datetime.fromisoformat(raw.decode()))


class Conn:
    """Соединение для activity_feed поверх SQLite: курсор — оно же, «%s» — «?»."""

    def __init__(self, db):
        self.db, self.result = db, None

    def cursor(self):
        return self

    def execute(self, sql, params=()):
        self.result = self.db.execute(sql.replace("%s", "?"), params)

    def fetchall(self):
        return self.result.fetchall()


def database():
    """SQLite в памяти: журнал ROWS человека USER и прогресс его серий 1 и 2."""
    db = sqlite3.connect(":memory:", detect_types=sqlite3.PARSE_DECLTYPES)
    db.create_function("REGEXP", 2, lambda pattern, value: value is not None and re.search(pattern, value) is not None)
    db.executescript("""
        CREATE TABLE aviev_activity (user_id INTEGER, day DATE, kind TEXT, mal_id INTEGER, meta TEXT, at DATETIME,
                                     UNIQUE (user_id, day, kind, mal_id, meta));
        CREATE TABLE aviev_episode_progress (user_id INTEGER, mal_id INTEGER, episode_num INTEGER);
        CREATE TABLE aviev_user_lists (user_id INTEGER, mal_id INTEGER, title TEXT, poster_url TEXT);
        CREATE TABLE aviev_title_pages (mal_id INTEGER, title_ru TEXT, title_en TEXT, poster_url TEXT);
    """)
    db.executemany("INSERT INTO aviev_activity VALUES (?, ?, ?, ?, ?, ?)",
                   [(USER, date.fromisoformat(day), kind, MAL, f"ep={ep}", datetime.fromisoformat(f"{day} {hm}"))
                    for day, kind, ep, hm in ROWS])
    db.executemany("INSERT INTO aviev_episode_progress VALUES (?, ?, ?)", [(USER, MAL, 1), (USER, MAL, 2)])
    return db


class OneActionPerEpisodeDay(unittest.TestCase):
    def test_start_and_continue_of_one_episode_on_one_day_are_one_action(self):
        conn = Conn(database())

        @contextmanager
        def connect():
            """Соединение с SQLite вместо базы."""
            yield conn

        with patch.object(activity_feed, "connect", connect), patch.object(activity_feed, "utc_now", return_value=NOW):
            feed = activity_feed.fetch_recent_paged(USER, offset=0, limit=10, group=None)["items"]
            graph = activity_feed.graph_for_user(USER, days=30)
        self.assertEqual([(item["kind"], item["episode_num"], item["at"][:10]) for item in feed],
                         [("watch_start", 2, "2026-12-15"), ("watch_continue", 1, "2026-12-15"),
                          ("watch_start", 1, "2026-12-14")])
        days = {cell["d"]: cell["n"] for cell in graph["days"]}
        self.assertEqual((days["2026-12-14"], days["2026-12-15"], graph["totals"]["events"]), (1, 2, 3))
        self.assertEqual(graph["totals"]["by_kind"], {"watch_start": 2, "watch_continue": 1})
        self.assertEqual([item["kind"] for item in graph["recent"]], [item["kind"] for item in feed])


if __name__ == "__main__":
    unittest.main()
