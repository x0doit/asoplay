"""
Пропуск опенинга: поправки зрителей («Неточно?») — общий край по согласию двоих и приём POST /src/skip/fix — без базы.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Общий край — среднее самой большой группы поправок разных зрителей не дальше 3 с друг от друга, один зритель — только
себе. POST принимает только края внутри файла (эндинг — во второй половине, опенинг — начало раньше конца), только при
включённом поиске и с файлом той же длины; край для всех сменился — кадр «skips». Свой поиск сохранил другую длину
файла — края людей и поправки серии снимаются. База (SQLite в памяти), ключи и кадр подменены.
"""
import asyncio
import re
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import datetime
from unittest import mock

from fastapi import HTTPException

from core.api.sections.sources import skip as route
from core.functions import skip_fixes, skip_store, skip_switch
from core.functions.skip.edges import Edges
from core.functions.skip_store import Group

KEY = "0123456789abcdef0123456789abcdef"
DUB = {"type": "dub", "source": "oldyummy", "iframe_url": "//kodikplayer.com/serial/1/abc/720p", "name": "AniLibria"}
GROUP = Group(52991, "kodik", "anilibria")
NOW = datetime(2026, 12, 25, 12, 0)
FAKE, REAL = 2880, 14400  # десятых: подставная длина файла (288 с) и настоящая (24 мин)
TABLES = """
    CREATE TABLE aviev_skip_times (mal_id INTEGER, kind TEXT, dub TEXT, episode INTEGER, duration INTEGER,
        op_start INTEGER, op_end INTEGER, ed_start INTEGER, op_from TEXT, ed_from TEXT,
        rechecked INTEGER NOT NULL DEFAULT 0, details TEXT, updated_at TEXT, PRIMARY KEY (mal_id, kind, dub, episode));
    CREATE TABLE aviev_skip_fixes (user_id INTEGER, mal_id INTEGER, kind TEXT, dub TEXT, episode INTEGER, edge TEXT,
        value INTEGER, created_at TEXT, PRIMARY KEY (user_id, mal_id, kind, dub, episode, edge));
"""


class Sqlite:
    """Соединение skip_fixes и skip_store поверх SQLite в памяти: курсор — оно же, обороты MySQL — в обороты SQLite."""

    def __init__(self):
        self.db, self.result = sqlite3.connect(":memory:"), None
        self.db.executescript(TABLES)

    @contextmanager
    def connect(self):
        yield self

    def cursor(self):
        return self

    def execute(self, sql, params=()):
        sql = (sql.replace("%s", "?").replace("INSERT IGNORE", "INSERT OR IGNORE").replace(" FOR UPDATE", "")
               .replace("ON DUPLICATE KEY UPDATE", "ON CONFLICT DO UPDATE SET"))
        self.result = self.db.execute(re.sub(r"VALUES\((\w+)\)", r"excluded.\1", sql),
                                      [str(p) if isinstance(p, datetime) else p for p in params])

    def fetchone(self):
        return self.result.fetchone()

    def fetchall(self):
        return self.result.fetchall()

    def commit(self):
        self.db.commit()


class Fixes(unittest.TestCase):
    def test_shared_edge_needs_two_viewers_within_three_seconds(self):
        self.assertIsNone(skip_fixes.agreed([905]))  # один зритель — только себе
        self.assertIsNone(skip_fixes.agreed([905, 960]))  # разошлись больше чем на 3 с
        self.assertEqual(skip_fixes.agreed([905, 925]), 915)
        self.assertEqual(skip_fixes.agreed([100, 905, 925, 930]), 920)  # больше согласных — их край

    def test_post_rules_and_frame(self):
        post = lambda **edges: asyncio.run(route.skip_fix(  # noqa: E731
            route.FixIn(key=KEY, episode=5, d=1440.0, **edges), {"id": 7}))
        with mock.patch.object(route.sources, "title_of", return_value="mal:52991"), \
                mock.patch.object(route.sources, "get", return_value=DUB), \
                mock.patch.object(route.site_settings.state, "settings") as settings, \
                mock.patch.object(skip_fixes, "save", return_value=True) as save, \
                mock.patch.object(route.realtime.hub, "skips_event", mock.AsyncMock()) as frame:
            settings.skip = skip_switch.parse({"mode": "titles", "titles": [52991]})
            self.assertEqual(post(op_start=91.0, op_end=180.0), {"ok": True, "shared": True})
            self.assertEqual(save.call_args.args[:5], (7, GROUP, 5, 14400, {"op_start": 910, "op_end": 1800}))
            frame.assert_awaited_once_with(52991, 5, "kodik", "anilibria")
            for edges in ({}, {"op_start": 180.0, "op_end": 91.0}, {"ed_start": 600.0}, {"op_end": 1500.0}):
                with self.assertRaises(HTTPException) as bad:
                    post(**edges)
                self.assertEqual(bad.exception.status_code, 422)
            save.side_effect = skip_fixes.OtherFile()
            with self.assertRaises(HTTPException) as other:
                post(ed_start=1330.0)
            self.assertEqual(other.exception.status_code, 409)
            settings.skip = skip_switch.OFF
            with self.assertRaises(HTTPException) as off:
                post(ed_start=1330.0)
            self.assertEqual(off.exception.status_code, 403)
            self.assertEqual(save.call_count, 2)  # неверные края и выключенный поиск до базы не дошли

    def test_other_file_length_drops_people_edges_and_fixes(self):
        db = Sqlite()
        with mock.patch.object(skip_fixes, "connect", db.connect), mock.patch.object(skip_store, "connect", db.connect):
            for user in (7, 8):  # двое с подставной длиной: опенинг [130, 144] с и эндинг со 150-й — по её половинам
                skip_fixes.save(user, GROUP, 5, FAKE, {"op_start": 1300, "op_end": 1440, "ed_start": 1500}, NOW)
            self.assertEqual(skip_store.times(GROUP, 5)[:6], (1300, 1440, 1500, "people", "people", FAKE))
            self.assertEqual(skip_store.save_times(GROUP, {5: (Edges(910, 1810, 13000), REAL, {})}, NOW), [5])
            self.assertEqual(skip_store.times(GROUP, 5)[:6], (910, 1810, 13000, "audio", "audio", REAL))
            self.assertEqual(db.db.execute("SELECT COUNT(*) FROM aviev_skip_fixes").fetchone(), (0,))


if __name__ == "__main__":
    unittest.main()
