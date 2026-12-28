"""
Когда хаб AsoPlay просит числа колокольчика заново (core/functions/social_counters.py): человек вернулся на экран после
перерыва — и с hide_presence, о ком соцсеть событий не шлёт; соцсеть снова считает его «здесь» (снял hide_presence на
экране); notify и account_state — тем, кому они; соцсеть приняла снимок после переподключения (snapshot_ok) — догон
всех, а сам снимок догон не начинает; сломанный хаб не рвёт связь с соцсетью. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core.api.sections import realtime as realtime_ws
from core.classes import as_realtime
from core.functions import presence, presence_batch, privacy as privacy_rules, realtime, realtime_social, sessions
from core.functions import social_counters


class FakeClock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class FakeWS:
    headers = {"user-agent": "Firefox"}

    async def send_json(self, data):
        pass

    async def close(self, code=1000):
        pass


class PresenceTriggers(unittest.TestCase):
    """Сакура (1) на AsoPlay; кого спросить заново — по вызовам social_counters.changed."""

    def setUp(self):
        self.clock = FakeClock()
        self.hub = realtime.Hub(clock=self.clock)
        self.hub.social.presence = lambda *_, **__: None
        self.privacy, self.asked = {}, []
        patches = [
            patch.object(presence, "presence", presence.Presence(grace=30, clock=self.clock)),
            patch.object(privacy_rules, "for_users", side_effect=lambda ids: {u: self.privacy[u] for u in ids if u in self.privacy}),
            patch.object(social_counters, "changed", side_effect=lambda hub, ids: self.asked.extend(ids)),
            patch.object(realtime_social, "status_provider", lambda: {"ok": True, "sources": [], "vpn": False}),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.tab = self.hub.join(FakeWS(), {"id": 1, "name": "Сакура", "avatar": None, "profile_path": "/@u1"}, "s1", "198.51.100.7")

    def frame(self, **data):
        asyncio.run(self.hub.handle(self.tab, json.dumps(data)))

    def away(self):
        """Вкладка в фоне дольше GRACE: для соцсети и друзей человек ушёл."""
        self.frame(type="visible", value=False)
        self.clock.t += 31
        asyncio.run(self.hub.publish(1))  # пауза кончилась — то, что делает таймер «вышел»

    def test_coming_back_to_the_screen_asks_once_per_return(self):
        self.frame(type="visible", value=True)
        self.assertEqual(self.asked, [1])  # соцсеть впервые узнаёт, что он «здесь»: до этого событий о нём не было
        self.frame(type="visible", value=True)
        self.frame(type="watching", mal_id=52991, title="Фрирен")
        self.frame(type="visible", value=False)
        self.frame(type="visible", value=True)  # фон короче GRACE — для соцсети он не уходил
        self.assertEqual(self.asked, [1])
        self.away()
        self.assertEqual(self.asked, [1])
        self.frame(type="visible", value=True)
        self.assertEqual(self.asked, [1, 1])

    def test_hidden_presence_is_asked_on_every_return_too(self):
        self.privacy[1] = privacy_rules.Privacy(hide_presence=True)
        self.frame(type="visible", value=True)
        self.away()  # соцсети он «здесь» не был — «вышел» ей не уходит, но с экрана ушёл
        self.assertNotIn(1, self.hub.on_screen)
        self.frame(type="visible", value=True)
        self.assertEqual(self.asked, [1, 1])

    def test_showing_presence_again_on_screen_asks_once(self):
        self.privacy[1] = privacy_rules.Privacy(hide_presence=True)
        self.frame(type="visible", value=True)
        self.privacy[1] = privacy_rules.Privacy()
        asyncio.run(self.hub.privacy_changed(1))  # соцсеть снова считает его «здесь»: события о нём пойдут с этой минуты
        self.assertEqual(self.asked, [1, 1])
        asyncio.run(self.hub.privacy_changed(1))
        self.assertEqual(self.asked, [1, 1])


class SocialTriggers(unittest.IsolatedAsyncioTestCase):
    async def test_notify_and_account_state_ask_for_the_people_they_are_for(self):
        hub, asked = realtime.Hub(), []
        with patch.object(social_counters, "changed", side_effect=lambda _, ids: asked.append(ids)):
            await hub.on_social_event("notify", {"kind": "message"}, [7, 8])
            await hub.on_social_event("account_state", {}, [9])
        self.assertEqual(asked, [[7, 8], [9]])

    async def test_the_accepted_snapshot_catches_everyone_up_but_the_snapshot_itself_does_not(self):
        hub, caught = realtime.Hub(), []
        with patch.object(social_counters, "catch_up", side_effect=caught.append), \
                patch.object(presence_batch, "build_batch", return_value={"users": [], "watching": []}):
            await hub.social_snapshot()
            self.assertEqual(caught, [])  # соцсеть снимок ещё не приняла: события после него могли бы не дойти
            await hub.on_social_event("snapshot_ok", {}, [])
        self.assertEqual(caught, [hub])

    async def test_the_link_hands_snapshot_ok_to_the_hub_and_a_broken_hub_keeps_the_link(self):
        events = []

        async def on_event(name, data, to):
            events.append((name, data, to))
            raise RuntimeError("hub is broken")
        link = as_realtime.SocialLink(None, on_event)
        with self.assertLogs("asoplay.as_realtime", "ERROR"):
            self.assertIsNone(await link._handle(json.dumps({"type": "snapshot_ok", "accepted": 3, "ignored": 0})))
            self.assertIsNone(await link._handle(json.dumps({"type": "event", "event": "notify", "data": {}, "to": [7]})))
        self.assertEqual(events, [("snapshot_ok", {}, []), ("notify", {}, [7])])


class Endpoint(unittest.TestCase):
    """Настоящий /ws: первая ли вкладка, решается до первого await (до hello), а сбой там не мешает leave."""

    def setUp(self):
        app = FastAPI()
        app.include_router(realtime_ws.router)
        self.client, self.hub, self.order = TestClient(app), realtime.Hub(), []
        send = self.hub.send

        async def record(conn, data):
            self.order.append(f"send:{data.get('type')}")
            await send(conn, data)
        self.hub.send = record
        sakura = {"id": 1, "name": "Сакура", "avatar": None, "profile_path": "/@u1"}
        patches = [
            patch.object(realtime, "hub", self.hub), patch.object(presence, "presence", presence.Presence(clock=FakeClock())),
            patch.object(privacy_rules, "for_users", return_value={}),
            patch.object(realtime, "session_user", side_effect=lambda session, *where: sakura if session else None),
            patch.object(realtime_social, "status_provider", lambda: {"ok": True, "sources": [], "vpn": False}),
            patch.object(realtime.Hub, "spawn", lambda self, coro: coro.close()),  # друзья и greet здесь не нужны
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.client.cookies.set(sessions.COOKIE_NAME, "t" * 64)

    def test_the_first_tab_is_decided_before_hello(self):
        def joined(hub, conn):
            self.order.append(f"joined:{len(hub.by_user.get(conn.user_id, ()))}")
        with patch.object(social_counters, "joined", side_effect=joined), \
                self.client.websocket_connect("/ws", headers={"origin": "http://testserver"}) as ws:
            self.assertEqual(ws.receive_json()["type"], "hello")
        self.assertEqual(self.order[:2], ["joined:1", "send:hello"])

    def test_a_failure_in_joined_still_frees_the_tab(self):
        with patch.object(social_counters, "joined", side_effect=RuntimeError("broken")), \
                self.client.websocket_connect("/ws", headers={"origin": "http://testserver"}):
            pass  # выход ждёт, пока сервер закончит с этой вкладкой
        self.assertEqual((self.hub.conns, self.hub.by_user), ({}, {}))  # место в MAX_TABS_PER_USER свободно


if __name__ == "__main__":
    unittest.main()
