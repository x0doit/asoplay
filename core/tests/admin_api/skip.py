"""
Края администратора для поиска опенинга: группы тайтла, страница серий с курсором, запись пары и начала эндинга,
снятие с возвратом к своему поиску и к согласию зрителей, журнал skip.edges, кадр skips и ошибки 404, 409, 422.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/admin_api: вход (core/tests/test_admin_api.py) собирает части по порядку. База — SQLite в памяти
(core/tests/test_skip_fix.py), время строк из неё — datetime, как у MySQL; кадр и выключатель подменены.
"""
import json
import re
import sqlite3
import time
from datetime import datetime, timezone
from unittest import mock

from core.admin import auth as admin_auth
from core.admin import skip as admin_skip
from core.functions import skip_admin

from core.tests.admin_api.lib import PanelCase
from core.tests.test_skip_fix import TABLES, Sqlite

BASE = "/api/admin/skip/titles/52991"
GROUP = {"kind": "kodik", "dub": "anilibria"}
# Время строк — строкой SQLite; запись маршрута кладёт str(datetime), с микросекундами
STAMP = re.compile(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?")
NOON = int(datetime(2026, 12, 25, 12, tzinfo=timezone.utc).timestamp())  # updated_at строк ROWS — Unix в ответе
# Серия 5 — край своего поиска: в details края до запаса, зрителю — с запасом (опенинг +5 / −1 с, эндинг +5 с).
# Серия 6 — строку завела поправка зрителя: своего поиска нет, на начале эндинга сошлись двое (1330 и 1332 с).
ROWS = """
    INSERT INTO aviev_title_pages VALUES (52991, 'Магическая битва', 'Jujutsu Kaisen');
    INSERT INTO aviev_skip_times VALUES (52991, 'kodik', 'anilibria', 5, 14400, 950, 1790, 13050, 'audio', 'audio', 0,
        '{"op":[90.0,180.0,3,0],"ed":[1300.0,1420.0,3,0]}', '2026-12-25 12:00:00');
    INSERT INTO aviev_skip_times VALUES (52991, 'kodik', 'anilibria', 6, 14400, NULL, NULL, 13310, NULL, 'people', 0,
        NULL, '2026-12-25 12:00:00');
    INSERT INTO aviev_skip_fixes VALUES (7, 52991, 'kodik', 'anilibria', 6, 'ed_start', 13300, '2026-12-25 11:00:00');
    INSERT INTO aviev_skip_fixes VALUES (8, 52991, 'kodik', 'anilibria', 6, 'ed_start', 13320, '2026-12-25 11:00:00');
"""


class Db(Sqlite):
    """База test_skip_fix с названиями тайтлов; время строк — datetime, как его отдаёт MySQL. Маршруты ходят в базу
    из потока (asyncio.to_thread) — соединение своё, не привязанное к потоку, где создано."""

    def __init__(self):
        self.db, self.result = sqlite3.connect(":memory:", check_same_thread=False), None
        self.db.executescript(TABLES + "CREATE TABLE aviev_title_pages (mal_id INTEGER, title_ru TEXT, title_en TEXT);"
                              + ROWS)

    def fetchone(self):
        row = super().fetchone()
        return row and tuple(self._time(v) for v in row)

    def fetchall(self):
        return [tuple(self._time(v) for v in row) for row in super().fetchall()]

    @staticmethod
    def _time(value):
        return datetime.fromisoformat(value) if isinstance(value, str) and STAMP.fullmatch(value) else value


class SkipEdgeTests(PanelCase):
    def setUp(self):
        super().setUp()
        self.db = Db()
        self.frame = mock.AsyncMock()
        for patch in (mock.patch.object(skip_admin, "connect", self.db.connect),
                      mock.patch.object(admin_skip.realtime.hub, "skips_event", self.frame),
                      mock.patch.object(admin_skip.site_settings, "skip_on", return_value=True)):
            patch.start()
            self.addCleanup(patch.stop)

    def put(self, episode, duration=1440.0, op_start=None, op_end=None, ed_start=None, ts=None):
        body = {**GROUP, "duration": duration, "op_start": op_start, "op_end": op_end, "ed_start": ed_start}
        return self.panel.call("PUT", f"{BASE}/episodes/{episode}", body, ts=ts)

    def audit(self):
        rows = self.db.db.execute("SELECT user_id, action, target, details FROM aviev_admin_audit ORDER BY id")
        return [(u, a, t, json.loads(d)) for u, a, t, d in rows.fetchall()]

    def test_title_groups_and_episode_pages(self):
        title = self.panel.call("GET", BASE).json()["data"]
        self.assertEqual(title, {"mal_id": 52991, "title": "Магическая битва", "on": True,
                                 "groups": [{**GROUP, "episodes": 2, "admin": 0}]})
        with mock.patch.object(admin_auth, "PAGE", 1):
            first = self.panel.call("GET", f"{BASE}/episodes?kind=kodik&dub=anilibria").json()["data"]
            second = self.panel.call("GET", f"{BASE}/episodes?kind=kodik&dub=anilibria&cursor=5").json()["data"]
        self.assertEqual(first["next_cursor"], "5")
        self.assertEqual(first["items"], [{"episode": 5, "duration": 1440.0, "op": [95.0, 179.0], "op_from": "audio",
                                           "ed": 1305.0, "ed_from": "audio", "searched": True, "fixes": 0,
                                           "updated_at": NOON}])
        self.assertEqual((second["next_cursor"], second["items"]),
                         (None, [{"episode": 6, "duration": 1440.0, "op": None, "op_from": None, "ed": 1331.0,
                                  "ed_from": "people", "searched": False, "fixes": 2, "updated_at": NOON}]))
        bad = self.panel.call("GET", f"{BASE}/episodes?kind=vk&dub=anilibria")
        self.assertEqual((bad.status_code, bad.json()["error"]["message"]), (422, "Неверное поле: kind"))

    def test_admin_edges_set_and_dropped_back_to_search_and_viewers(self):
        now = int(time.time())
        answer = self.put(5, op_start=85.0, op_end=175.0, ts=now)
        self.assertEqual(answer.status_code, 200)
        self.assertEqual({k: answer.json()["data"][k] for k in ("op", "op_from", "ed", "ed_from")},
                         {"op": [85.0, 175.0], "op_from": "admin", "ed": 1305.0, "ed_from": "audio"})
        self.frame.assert_awaited_once_with(52991, 5, "kodik", "anilibria")
        # то же другой подписью (тот же ts — та же подпись, повтор, 401): 200, прежнее время, без журнала и кадра
        same = self.put(5, op_start=85.0, op_end=175.0, ts=now - 1)
        self.assertEqual((same.status_code, same.json()["data"]["updated_at"]),
                         (200, answer.json()["data"]["updated_at"]))
        self.assertEqual(self.frame.await_count, 1)
        dropped = self.put(5).json()["data"]  # снят — опять край своего поиска по details
        self.assertEqual((dropped["op"], dropped["op_from"]), ([95.0, 179.0], "audio"))
        self.put(6, ed_start=1350.0)
        back = self.put(6).json()["data"]  # снят — опять согласие двоих
        self.assertEqual((back["ed"], back["ed_from"], back["fixes"]), (1331.0, "people", 2))
        group = {**GROUP, "duration": 1440.0}
        self.assertEqual(self.audit(), [
            (3, "skip.edges", "skip:52991.5", {**group, "op": {"was": [95.0, 179.0], "now": [85.0, 175.0]}}),
            (3, "skip.edges", "skip:52991.5", {**group, "op": {"was": [85.0, 175.0], "now": [95.0, 179.0]}}),
            (3, "skip.edges", "skip:52991.6", {**group, "ed": {"was": 1331.0, "now": 1350.0}}),
            (3, "skip.edges", "skip:52991.6", {**group, "ed": {"was": 1350.0, "now": 1331.0}}),
        ])
        self.assertEqual(self.frame.await_count, 4)  # по кадру на запись, сменившую края

    def test_bad_edges_other_file_and_unknown_episode_write_nothing(self):
        for edges, message in (({"op_start": 85.0}, "Опенинг — оба края"),
                               ({"ed_start": 600.0}, "Начало эндинга — во второй половине серии"),
                               ({"op_start": 85.0, "op_end": 1500.0}, "Опенинг — начало раньше конца, внутри серии")):
            bad = self.put(5, **edges)
            self.assertEqual((bad.status_code, bad.json()["error"]["message"]), (422, message))
        lost = self.panel.call("PUT", f"{BASE}/episodes/5", {**GROUP, "duration": 1440.0, "op_start": None,
                                                              "op_end": None})
        self.assertEqual((lost.status_code, lost.json()["error"]["code"]), (422, "validation_failed"))
        other = self.put(5, duration=1500.0, ed_start=1400.0)
        self.assertEqual((other.status_code, other.json()["error"]["code"]), (409, "other_file"))
        unknown = self.put(7, ed_start=1400.0)
        self.assertEqual((unknown.status_code, unknown.json()["error"]["code"]), (404, "episode_not_found"))
        self.assertEqual((self.audit(), self.frame.await_count), ([], 0))
