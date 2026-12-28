"""
Приватность и чтение из базы: пачки запросов, значения по умолчанию, API приватности и кадр «settings» вкладкам
человека, карточка тайтла.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/presence: вход (core/tests/test_presence.py) собирает части по порядку.
"""
import asyncio
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from core.api.sections import account
from core.api.sections.account import settings as account_settings
from core.auth import current_user_required
from core.functions import friends as friend_data, presence, privacy, realtime
from core.functions.realtime_tabs import Conn

from core.tests.presence.lib import FakeCursor, FakeConn


class DatabaseTests(unittest.TestCase):
    def test_privacy_reads_in_chunks_and_fills_defaults_for_missing_rows(self):
        cursor = FakeCursor([(3, 1, 0, 1)])
        with patch.object(privacy, "connect", return_value=FakeConn(cursor)):
            got = privacy.for_users(range(1, 1503))
        self.assertEqual(got, {3: privacy.Privacy(hide_presence=True, show_watching=False, hide_lists=True)})
        self.assertEqual([len(params) for _, params in cursor.queries], [1000, 502])
        self.assertIn("FROM aviev_privacy WHERE user_id IN (", cursor.queries[0][0])

    def test_nothing_to_look_up_means_no_query(self):
        no_query = AssertionError("no query expected")
        with patch.object(privacy, "connect", side_effect=no_query), patch.object(presence, "connect", side_effect=no_query), \
                patch.object(friend_data, "connect", side_effect=no_query):
            self.assertEqual(privacy.for_users([]), {})
            self.assertEqual(presence.title_cards([0]), {})
            self.assertEqual(friend_data.list_statuses(52991, []), {})


class PrivacyApiTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(account.router)
        app.dependency_overrides[current_user_required] = lambda: {"id": 5}
        self.client = TestClient(app)
        self.cursor = FakeCursor([])
        # Маршруты приватности пишут из раздела настроек аккаунта, читают — через core/functions/privacy.py
        for module in (account_settings, privacy):
            p = patch.object(module, "connect", side_effect=lambda: FakeConn(self.cursor))
            p.start()
            self.addCleanup(p.stop)

    def test_defaults_without_a_row(self):
        self.assertEqual(self.client.get("/account/privacy").json(),
                         {"hide_lists": False, "hide_activity": False, "hide_presence": False, "show_watching": False})

    def test_only_sent_fields_change(self):
        self.client.put("/account/privacy", json={"show_watching": True})
        sql, params = self.cursor.queries[0]
        self.assertIn("ON DUPLICATE KEY UPDATE show_watching=VALUES(show_watching), updated_at=VALUES(updated_at)", sql)
        self.assertEqual(params[:5], (5, 0, 0, 0, 1))
        self.cursor.queries.clear()
        self.client.put("/account/privacy", json={"hide_lists": True, "hide_activity": False})
        sql, _ = self.cursor.queries[0]
        self.assertIn("UPDATE hide_lists=VALUES(hide_lists), hide_activity=VALUES(hide_activity), updated_at", sql)
        self.assertNotIn("hide_presence=VALUES", sql)

    def test_a_saved_change_reaches_every_tab_of_the_person_and_no_one_else(self):
        # PUT шлёт полные значения после записи (строка базы — FakeCursor), настройки без extra
        parts = []
        with patch.object(realtime, "account_changed", side_effect=lambda uid, part: parts.append((uid, part))):
            self.cursor.rows = [(1, 0, '{"x": 1}', "AniLibria")]
            self.client.put("/account/settings", json={"auto_add_lists": False})
            self.cursor.rows = [(0, 0, 1, 1)]
            self.client.put("/account/privacy", json={"hide_presence": True})
        self.assertEqual(parts, [
            (5, {"settings": {"autonext": True, "auto_add_lists": False, "favorite_dub": "AniLibria"}}),
            (5, {"privacy": {"hide_lists": False, "hide_activity": False, "hide_presence": True, "show_watching": True}}),
        ])
        # Хаб: кадр в обе вкладки человека 5, во вкладку человека 6 — нет
        hub, tabs = realtime.Hub(), {1: FakeWS(), 2: FakeWS(), 3: FakeWS()}
        for cid, uid in ((1, 5), (2, 5), (3, 6)):
            hub.conns[cid] = Conn(ws=tabs[cid], id=cid, user_id=uid, session="s", ip="", brief=None)
            hub.by_user.setdefault(uid, set()).add(cid)
        asyncio.run(hub.account_changed(5, parts[1][1]))
        frame = {"type": "settings", **parts[1][1]}
        self.assertEqual([tabs[cid].sent for cid in (1, 2, 3)], [[frame], [frame], []])


class FakeWS:
    """Вкладка хаба: что ей отправлено."""

    def __init__(self):
        self.sent = []

    async def send_json(self, data):
        self.sent.append(data)


class TitleCardTests(unittest.TestCase):
    def test_title_and_poster_come_from_the_title_page_cache(self):
        cursor = FakeCursor([(52991, "Фрирен", "Frieren", "https://cdn.myanimelist.net/images/anime/1015/138006l.jpg"), (1, "", "Cowboy Bebop", "javascript:alert(1)"), (2, "", "", "")])
        with patch.object(presence, "connect", return_value=FakeConn(cursor)):
            got = presence.title_cards([52991, 1, 2])
        self.assertEqual(got, {52991: ("Фрирен", "https://cdn.myanimelist.net/images/anime/1015/138006l.jpg"), 1: ("Cowboy Bebop", "")})
        self.assertIn("poster_url", cursor.queries[0][0])
