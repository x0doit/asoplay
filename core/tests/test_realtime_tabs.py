"""
Живое соединение (/ws), вкладки: испорченные и лишние кадры, лимиты на человека и на гостевой адрес
(core/functions/realtime_tabs.py); маршрут /ws — только страницы этого сайта, гость получает статус сервера, вкладка
человека отмечает его, лишняя вкладка — отказ. Живую базу и соцсеть не трогают.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import json
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from core.api.sections import realtime as realtime_ws
from core.functions import presence, privacy as privacy_rules, realtime, realtime_social, realtime_tabs, sessions
from core.tests.realtime_harness import FakeClock, HubCase, user

SESSION_USER = realtime.session_user  # настоящая: проверки маршрута /ws подменяют её в setUp


class TabsTests(HubCase):
    def test_bad_frames_are_ignored(self):
        sakura, _ = self.connect(1, "Сакура")
        for text in ("not json", "[1, 2]", json.dumps({"type": "watching", "mal_id": True}),
                     json.dumps({"type": "visible", "value": True, "pad": "x" * realtime_tabs.MAX_FRAME})):
            self.run_async(self.hub.handle(sakura, text))
        self.assertEqual(self.store.current(), {})
        self.frame(sakura, type="visible", value=True)
        self.frame(sakura, type="watching", mal_id=-5, title="x")
        self.assertEqual(self.store.current()[1].mal_id, 0)

    def test_too_many_frames_are_dropped(self):
        sakura, ws = self.connect(1, "Сакура")
        for _ in range(realtime_tabs.FRAME_LIMIT + 5):
            self.frame(sakura, type="ping")
        self.assertEqual(len(ws.events("pong")), realtime_tabs.FRAME_LIMIT)
        self.clock.t += realtime_tabs.FRAME_WINDOW
        self.frame(sakura, type="ping")
        self.assertEqual(len(ws.events("pong")), realtime_tabs.FRAME_LIMIT + 1)

    def test_limits_per_person_and_per_guest_address(self):
        with patch.object(realtime_tabs, "MAX_TABS_PER_USER", 2), patch.object(realtime_tabs, "MAX_GUESTS_PER_IP", 1):
            self.connect(1, "Сакура")
            self.assertTrue(self.hub.has_room(user(1, "Сакура"), "198.51.100.7"))
            self.connect(1, "Сакура")
            self.assertFalse(self.hub.has_room(user(1, "Сакура"), "198.51.100.7"))
            guest, _ = self.connect(0, "")
            self.assertFalse(self.hub.has_room(None, "198.51.100.7"))
            self.assertTrue(self.hub.has_room(None, "198.51.100.8"))
            self.run_async(self.hub.leave(guest))
            self.assertTrue(self.hub.has_room(None, "198.51.100.7"))


class EndpointTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(realtime_ws.router)
        self.client = TestClient(app)
        self.store = presence.Presence(clock=FakeClock())
        self.hub = realtime.Hub()
        self.users = {"t" * 64: user(1, "Сакура")}
        patches = [
            patch.object(realtime, "hub", self.hub),
            patch.object(presence, "presence", self.store),
            patch.object(privacy_rules, "for_users", return_value={}),
            patch.object(realtime, "session_user", side_effect=lambda s, *where: self.users.get(s)),
            patch.object(realtime_social, "status_provider", lambda: {"ok": True, "sources": ["kodik"], "vpn": False}),
            # Друзей здесь не грузим: фоновую задачу закрываем, не запуская
            patch.object(realtime.Hub, "spawn", lambda self, coro: coro.close()),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def test_only_pages_of_this_site_may_connect(self):
        for headers in ({}, {"origin": "https://evil.test"}, {"origin": "null"}):
            with self.assertRaises(WebSocketDisconnect), self.client.websocket_connect("/ws", headers=headers) as ws:
                ws.receive_json()
        with patch.object(realtime_ws, "extra_origins", {"http://127.0.0.1:5500"}), \
                self.client.websocket_connect("/ws", headers={"origin": "http://127.0.0.1:5500"}) as ws:
            self.assertEqual(ws.receive_json()["type"], "hello")

    def test_a_guest_gets_the_server_status(self):
        with self.client.websocket_connect("/ws", headers={"origin": "http://testserver"}) as ws:
            self.assertEqual(ws.receive_json(), {"type": "hello", "user_id": None,
                                                 "status": {"ok": True, "sources": ["kodik"], "vpn": False}})
            ws.send_json({"type": "ping"})
            self.assertEqual(ws.receive_json(), {"type": "pong"})

    def test_a_signed_in_tab_marks_its_person_and_leaving_starts_the_grace(self):
        self.client.cookies.set(sessions.COOKIE_NAME, "t" * 64)
        with self.client.websocket_connect("/ws", headers={"origin": "http://testserver"}) as ws:
            self.assertEqual(ws.receive_json()["user_id"], 1)
            ws.send_json({"type": "visible", "value": True})
            ws.send_json({"type": "watching", "mal_id": 52991, "title": "Фрирен"})
            ws.send_json({"type": "ping"})
            ws.receive_json()                                            # pong: кадры выше уже обработаны
            self.assertEqual(self.store.current()[1].mal_id, 52991)
        self.assertEqual(self.hub.conns, {})
        self.assertIn(1, self.store.current())                           # ещё GRACE секунд после закрытия

    def test_a_session_that_cannot_be_checked_now_is_refused_not_let_in_as_a_guest(self):
        self.client.cookies.set(sessions.COOKIE_NAME, "t" * 64)
        with patch.object(realtime, "session_user", side_effect=realtime.SessionUnknown()), \
                self.assertRaises(WebSocketDisconnect) as caught, \
                self.client.websocket_connect("/ws", headers={"origin": "http://testserver"}) as ws:
            ws.receive_json()  # гостевого hello нет: его вкладка вошедшего сочла бы концом входа
        self.assertEqual(caught.exception.code, 1013)  # повтор позже — вход цел
        self.assertEqual((self.hub.conns, self.store.current()), ({}, {}))

    def test_unknown_is_not_a_guest_and_a_closed_session_is(self):
        with patch.object(sessions, "touch_session", side_effect=sessions.session_people.Unavailable()), \
                self.assertRaises(realtime.SessionUnknown):
            SESSION_USER("t" * 64)
        with patch.object(sessions, "touch_session", side_effect=RuntimeError("table is gone")), \
                self.assertRaises(realtime.SessionUnknown):
            SESSION_USER("t" * 64)
        with patch.object(sessions, "touch_session", return_value=None):
            self.assertIsNone(SESSION_USER("t" * 64))  # закрыта или истекла — гость

    def test_a_full_house_is_refused(self):
        self.client.cookies.set(sessions.COOKIE_NAME, "t" * 64)
        with patch.object(realtime_tabs, "MAX_TABS_PER_USER", 1), \
                self.client.websocket_connect("/ws", headers={"origin": "http://testserver"}) as first:
            first.receive_json()
            with self.assertRaises(WebSocketDisconnect), \
                    self.client.websocket_connect("/ws", headers={"origin": "http://testserver"}) as second:
                second.receive_json()


if __name__ == "__main__":
    unittest.main()
