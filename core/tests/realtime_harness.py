"""
Общая обвязка проверок живого соединения (test_realtime*.py): поддельные часы и вкладка, люди, сломанное состояние
сервера и хаб с подменами — без базы и соцсети. Не раздел проверок (run.py берёт только test_*.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import unittest
from unittest.mock import patch

from core.classes import accounts
from core.functions import presence, privacy as privacy_rules, realtime, realtime_social


class FakeClock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class FakeWS:
    def __init__(self):
        self.sent = []
        self.closed = None
        self.headers = {"user-agent": "Mozilla/5.0 Firefox/131"}

    async def send_json(self, data):
        self.sent.append(data)

    async def close(self, code=1000):
        self.closed = code

    def events(self, kind="presence"):
        return [m for m in self.sent if m.get("type") == kind]


def user(uid, name):
    return {"id": uid, "name": name, "avatar": f"https://social.test/a/{uid}.jpg", "profile_path": f"/@user{uid}"}


def broken_status():
    raise OSError("source registry is down")


class HubCase(unittest.TestCase):
    """Сакура (1) и Наруто (2) — друзья, Хината (3) Сакуре не друг."""

    def setUp(self):
        self.clock = FakeClock()
        self.store = presence.Presence(grace=30, clock=self.clock)
        self.privacy = {}
        self.titles = {52991: ("Фрирен, провожающая в последний путь", "https://cdn.myanimelist.net/images/anime/1015/138006l.jpg")}
        self.hub = realtime.Hub(clock=self.clock)
        patches = [
            patch.object(presence, "presence", self.store),
            patch.object(privacy_rules, "for_users", side_effect=lambda ids: {u: self.privacy[u] for u in ids if u in self.privacy}),
            patch.object(presence, "title_cards", side_effect=lambda ids: {m: self.titles[m] for m in ids if m in self.titles}),
            # Открытый профиль из соцсети (friend_lists): никто аккаунт не удалял
            patch.object(accounts, "by_id", side_effect=lambda uid: {**user(uid, ""), "deleted": False}),
            # Hub без core.py: состояние сервера связываем явно, как core.py
            patch.object(realtime_social, "status_provider", lambda: {"ok": True, "sources": [], "vpn": False}),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def run_async(self, coro):
        return asyncio.run(coro)

    def connect(self, uid, name, friends=()):
        ws = FakeWS()
        conn = self.hub.join(ws, user(uid, name) if uid else None, f"s{uid}" if uid else "", "198.51.100.7")
        if uid:
            self.hub.set_friends(uid, frozenset(friends))
        return conn, ws

    def frame(self, conn, **data):
        self.run_async(self.hub.handle(conn, json.dumps(data)))
