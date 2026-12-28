"""
Скрытое присутствие для соцсети (clients.md 9.1; core/functions/realtime_presence.py _tell, presence.py around): видим —
вкладка на экране или пауза GRACE, без hide_presence — {online: true, watching}; скрыт — вкладки есть, но в фоне, в
простое или с hide_presence, и пауза GRACE после последней (перезагрузку держим мы) — {online: true, hidden: true} без
«смотрит»; иначе — {online: false}. Кадр — только при изменении; видим ↔ скрыт не выводит человека из набора соцсети
(online: false нет — второго толчка account_state тоже). Снимок — с hidden, пакет раз в минуту (9.4) — без. «В сети на
AsoPlay» для друзей не меняется. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import unittest
from unittest.mock import patch

from core.classes import as_realtime
from core.config.config import SITE_URL
from core.functions import presence, presence_batch, privacy as privacy_rules, realtime, realtime_social

WATCHING = {"title": "Фрирен", "url": f"{SITE_URL}/anime/52991"}


class FakeClock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class FakeWS:
    headers = {"user-agent": "Firefox"}

    def __init__(self):
        self.sent = []

    async def send_json(self, data):
        self.sent.append(data)

    async def close(self, code=1000):
        pass


class Hidden(unittest.TestCase):
    def setUp(self):
        self.clock = FakeClock()
        self.hub = realtime.Hub(clock=self.clock)
        self.hub.social.connected = True  # кадры соцсети — в её очередь, как на живом соединении
        self.privacy = {}
        patches = [
            patch.object(presence, "presence", presence.Presence(grace=30, clock=self.clock)),
            patch.object(privacy_rules, "for_users", side_effect=lambda ids: {u: self.privacy[u] for u in ids if u in self.privacy}),
            patch.object(presence, "title_cards", side_effect=lambda ids: {m: ("Фрирен", "") for m in ids}),
            patch.object(realtime_social, "status_provider", lambda: {"ok": True, "sources": [], "vpn": False}),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def tab(self, uid=1, friends=()):
        ws = FakeWS()
        conn = self.hub.join(ws, {"id": uid, "name": f"user{uid}", "avatar": None, "profile_path": f"/@u{uid}"}, f"s{uid}",
                             "198.51.100.7")
        self.hub.set_friends(uid, frozenset(friends))
        return conn, ws

    def frame(self, conn, **data):
        asyncio.run(self.hub.handle(conn, json.dumps(data)))

    def later(self, seconds=31):
        """Пауза кончилась — то, что делает таймер «вышел» (realtime_background.arm_fade)."""
        self.clock.t += seconds
        asyncio.run(self.hub.publish(1))

    def told(self):
        out = []
        while not self.hub.social._queue.empty():
            frame = self.hub.social._queue.get_nowait()
            out.append({k: v for k, v in frame.items() if k not in ("type", "user_id")})
        return out

    def test_three_states_follow_the_tabs(self):
        self.privacy[1] = privacy_rules.Privacy(show_watching=True)
        tab, _ = self.tab()
        self.frame(tab, type="visible", value=True)
        self.frame(tab, type="watching", mal_id=52991, title="Фрирен")
        self.frame(tab, type="visible", value=False)  # фон: пауза GRACE — ещё видим
        self.later()  # фон дольше паузы — скрыт, «смотрит» не уходит
        asyncio.run(self.hub.leave(tab))  # закрыл последнюю — скрыт ещё GRACE
        self.later()  # вкладок нет дольше паузы — ушёл
        self.assertEqual(self.told(), [{"online": True, "watching": None}, {"online": True, "watching": WATCHING},
                                       {"online": True, "hidden": True}, {"online": False}])

    def test_idle_turns_hidden_and_activity_brings_back_without_going_offline(self):
        tab, _ = self.tab()
        self.frame(tab, type="visible", value=True)
        # простой: вкладка сказала «не здесь» (js/shared/realtime.js, IDLE_AFTER)
        self.frame(tab, type="visible", value=False)
        self.later()
        self.frame(tab, type="visible", value=True)  # действие — снова здесь
        self.assertEqual(self.told(), [{"online": True, "watching": None}, {"online": True, "hidden": True},
                                       {"online": True, "watching": None}])

    def test_visible_hidden_visible_never_leaves_the_set(self):
        tab, _ = self.tab()
        self.frame(tab, type="visible", value=True)
        for _ in range(3):
            self.frame(tab, type="visible", value=False)
            self.later()
            self.frame(tab, type="visible", value=True)
        told = self.told()
        self.assertEqual(len(told), 7)  # видим, потом трижды скрыт и снова видим
        self.assertTrue(all(f["online"] for f in told))  # ни разу не ушёл: соцсеть повторный account_state не шлёт

    def test_hidden_presence_on_screen_is_hidden_without_watching_until_shown_again(self):
        self.privacy[1] = privacy_rules.Privacy(hide_presence=True, show_watching=True)
        tab, _ = self.tab()
        self.frame(tab, type="visible", value=True)
        self.frame(tab, type="watching", mal_id=52991, title="Фрирен")
        self.privacy[1] = privacy_rules.Privacy(show_watching=True)
        asyncio.run(self.hub.privacy_changed(1))
        self.assertEqual(self.told(), [{"online": True, "hidden": True}, {"online": True, "watching": WATCHING}])

    def test_a_reload_while_hidden_does_not_go_offline(self):
        tab, _ = self.tab()
        self.frame(tab, type="visible", value=False)  # открыта в фоне
        asyncio.run(self.hub.leave(tab))  # перезагрузка: закрылась…
        self.clock.t += 2
        again, _ = self.tab()  # …и открылась снова
        self.frame(again, type="visible", value=False)
        self.later()
        self.assertEqual(self.told(), [{"online": True, "hidden": True}])

    def test_friends_still_see_only_the_visible(self):
        _, friend = self.tab(2, friends={1})
        tab, _ = self.tab(1, friends={2})
        self.frame(tab, type="visible", value=False)  # скрыт: друзьям — ничего
        self.assertEqual([f for f in friend.sent if f.get("type") == "presence"], [])
        self.frame(tab, type="visible", value=True)
        self.assertEqual([f["on_asoplay"] for f in friend.sent if f.get("type") == "presence"], [True])

    def test_the_snapshot_lists_the_hidden_and_the_minute_batch_does_not(self):
        self.privacy[3] = privacy_rules.Privacy(hide_presence=True)
        for uid, visible in ((1, True), (2, False), (3, True)):
            conn, _ = self.tab(uid)
            self.frame(conn, type="visible", value=visible)
        snapshot = asyncio.run(self.hub.social_snapshot())
        self.assertEqual((snapshot["users"], snapshot["hidden"]), ([1], [2, 3]))
        self.assertNotIn("hidden", presence_batch.build_batch())  # в договоре 9.4 его нет

    def test_frames_follow_the_contract(self):
        link = as_realtime.SocialLink(None, None)
        link.connected = True
        link.presence(44, True, None, hidden=True)
        link.presence(20, True, WATCHING)
        link.presence(17, False, None)
        frames = [link._queue.get_nowait() for _ in range(3)]
        self.assertEqual(frames, [{"type": "presence", "user_id": 44, "online": True, "hidden": True},
                                  {"type": "presence", "user_id": 20, "online": True, "watching": WATCHING},
                                  {"type": "presence", "user_id": 17, "online": False}])


if __name__ == "__main__":
    unittest.main()
