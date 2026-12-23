"""
Живое соединение без опросов: «вышел» — таймером на конец паузы, остывание источника — событием и таймером конца, после
каждого снимка соцсети (snapshot_ok) — одна сверка сессий. Настоящий цикл событий и настоящие таймеры на малых сроках;
ждём кадр, а не время. Состав состояния сервера (без vpn) — test_health_cooling.py.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from core.functions import (erasure_schedule, presence, privacy as privacy_rules, realtime, realtime_background,
                            realtime_social, sessions, social_counters, source_health)
from core.tests.realtime_harness import FakeWS, user

GRACE = 0.05  # пауза после ухода, с — вместо 30
COOLDOWN = 0.05  # остывание источника, с — вместо 60
SLACK = 0.01  # запас таймеров после конца паузы или остывания, с — вместо 0,5
LIMIT = 5.0  # дольше кадра не ждём: провал, а не зависание
NAMES = ("a", "b")


class Tab(FakeWS):
    """Вкладка, кадра которой можно дождаться: признак — сам кадр, а не время."""

    def __init__(self):
        super().__init__()
        self.got = asyncio.Event()

    async def send_json(self, data):
        await super().send_json(data)
        self.got.set()

    async def until(self, kind, check):
        """Первый кадр kind, для которого check истинно; нет за LIMIT секунд — TimeoutError, проверка проваливается."""
        async with asyncio.timeout(LIMIT):
            while not (found := [f for f in self.events(kind) if check(f)]):
                self.got.clear()
                await self.got.wait()
        return found[0]


def status():
    """Состояние сервера, как его собирает core.py, — только по здоровью источников NAMES."""
    return {"ok": True, "sources": source_health.available_sources(NAMES),
            "cooling": [s for s in NAMES if not source_health.is_available(s)]}


class Events(unittest.IsolatedAsyncioTestCase):
    """Сакура (1) и Наруто (2) — друзья. Хаб запущен (start), соцсеть подменена: что ей сказано — в told."""

    async def asyncSetUp(self):
        self.hub = realtime.Hub()
        self.told, self.checked = [], []  # что сказано соцсети: (кто, в сети, скрыт); сессии, отданные на сверку
        saved = dict(source_health._STATES)
        source_health._STATES.clear()
        self.addCleanup(lambda: (source_health._STATES.clear(), source_health._STATES.update(saved)))
        social = self.hub.social

        def tell(uid, online, watching, hidden=False):
            self.told.append((uid, online, hidden))

        for item in (
            patch.object(presence, "presence", presence.Presence(grace=GRACE)),
            patch.object(privacy_rules, "for_users", return_value={}),
            patch.object(realtime_social, "status_provider", status),
            patch.object(realtime_background, "SLACK", SLACK),
            patch.object(source_health, "COOLDOWN_SECONDS", COOLDOWN),
            patch.object(source_health, "announce", self.hub.cooling_changed),  # как связывает core.py
            patch.object(sessions, "closed_among", side_effect=lambda tokens: self.checked.append(tokens) or []),
            patch.object(erasure_schedule, "soon"),
            patch.object(social_counters, "catch_up"),
            patch.object(social_counters, "changed"),
            patch.object(social, "start"),
            patch.object(social, "stop", AsyncMock()),
            patch.object(social, "presence", side_effect=tell),
        ):
            item.start()
            self.addCleanup(item.stop)
        await self.hub.start()
        self.addAsyncCleanup(self.hub.stop)

    def tab(self, uid, friends=()):
        ws = Tab()
        conn = self.hub.join(ws, user(uid, f"user{uid}"), f"s{uid}", "198.51.100.7")
        self.hub.set_friends(uid, frozenset(friends))
        return conn, ws

    async def test_leaving_is_told_when_the_pause_ends(self):
        _, naruto = self.tab(2, {1})
        sakura, _ = self.tab(1, {2})
        await self.hub.handle(sakura, json.dumps({"type": "visible", "value": True}))
        await self.hub.leave(sakura)  # последняя вкладка закрылась: ещё GRACE «здесь» — перезагрузка не мигает
        self.assertEqual([f["on_asoplay"] for f in naruto.events()], [True])
        left = await naruto.until("presence", lambda f: not f["on_asoplay"])
        self.assertEqual((left["user"]["id"], left["watching"]), (1, None))
        self.assertEqual(self.told, [(1, True, False), (1, False, False)])  # соцсети — «ушёл»

    async def test_cooling_starts_and_ends_with_one_frame_each(self):
        _, ws = self.tab(1)
        for _ in range(source_health.FAIL_THRESHOLD):
            source_health.mark_failure("a", httpx.ConnectError("refused"))
        cooled = await ws.until("status", lambda f: f["status"]["cooling"] == ["a"])
        back = await ws.until("status", lambda f: f["status"]["cooling"] == [])
        self.assertEqual((cooled["status"]["sources"], back["status"]["sources"]), (["b"], ["a", "b"]))
        self.assertEqual(len(ws.events("status")), 2)

    async def test_a_snapshot_runs_one_session_check(self):
        self.tab(1)
        self.tab(2)
        await self.hub.on_social_event("snapshot_ok", {}, [])
        await self.hub._check
        self.assertEqual(self.checked, [["s1", "s2"]])


if __name__ == "__main__":
    unittest.main()
