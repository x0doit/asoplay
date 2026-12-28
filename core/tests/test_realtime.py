"""
Живое соединение (/ws), хаб: присутствие для друзей, приватность, пауза после ухода, статус сервера, кадры «lists» и
«personal» (своя оценка и озвучка тайтла), выход и сверка сессий, остановка хаба. Вкладки (кадры и лимиты) и маршрут
/ws — test_realtime_tabs.py. Живую базу и соцсеть не трогают.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import unittest
from unittest.mock import MagicMock, patch

from core.api.sections.account import ratings
from core.functions import privacy as privacy_rules, realtime, realtime_social
from core.tests.realtime_harness import HubCase, broken_status


class HubTests(HubCase):
    def test_a_friend_sees_at_once_who_came_and_what_they_watch(self):
        naruto, naruto_ws = self.connect(2, "Наруто", friends={1})
        sakura, sakura_ws = self.connect(1, "Сакура", friends={2})
        self.privacy[1] = privacy_rules.Privacy(show_watching=True)
        self.frame(sakura, type="visible", value=True)
        self.frame(sakura, type="watching", mal_id=52991, title="из браузера")
        came, watches = naruto_ws.events()
        self.assertEqual((came["user"]["id"], came["on_asoplay"], came["watching"]), (1, True, None))
        self.assertEqual(came["user"], {"id": 1, "name": "Сакура", "avatar": "https://social.test/a/1.jpg", "profile_path": "/@user1"})
        self.assertEqual(watches["watching"], {"mal_id": 52991, "title": "Фрирен, провожающая в последний путь",
                                               "poster": "https://cdn.myanimelist.net/images/anime/1015/138006l.jpg", "path": "/anime/52991"})
        self.assertEqual(sakura_ws.events(), [])                        # Наруто ещё не на экране

    def test_nothing_is_sent_when_nothing_changed_for_friends(self):
        naruto, naruto_ws = self.connect(2, "Наруто", friends={1})
        sakura, _ = self.connect(1, "Сакура", friends={2})
        self.frame(sakura, type="visible", value=True)
        self.frame(sakura, type="watching", mal_id=52991, title="Фрирен")   # «что смотрю» не разрешено
        self.frame(sakura, type="visible", value=True)
        self.assertEqual(len(naruto_ws.events()), 1)

    def test_hidden_presence_reaches_nobody(self):
        _, naruto_ws = self.connect(2, "Наруто", friends={1})
        sakura, _ = self.connect(1, "Сакура", friends={2})
        self.privacy[1] = privacy_rules.Privacy(hide_presence=True, show_watching=True)
        self.frame(sakura, type="visible", value=True)
        self.frame(sakura, type="watching", mal_id=52991)
        self.assertEqual(naruto_ws.events(), [])

    def test_only_friends_hear_and_guests_cannot_mark_anyone(self):
        _, naruto_ws = self.connect(2, "Наруто", friends={1})
        hinata, _ = self.connect(3, "Хината", friends={4})
        guest, guest_ws = self.connect(0, "")
        self.frame(hinata, type="visible", value=True)
        self.frame(guest, type="visible", value=True)
        self.assertEqual(naruto_ws.events(), [])
        self.assertEqual(guest_ws.events(), [])
        self.assertNotIn(0, self.store.current())
        self.frame(guest, type="ping")
        self.assertEqual(guest_ws.events("pong"), [{"type": "pong"}])

    def test_leaving_is_announced_after_the_grace(self):
        _, naruto_ws = self.connect(2, "Наруто", friends={1})
        sakura, _ = self.connect(1, "Сакура", friends={2})
        self.frame(sakura, type="visible", value=True)
        self.run_async(self.hub.leave(sakura))
        self.assertEqual(len(naruto_ws.events()), 1)                    # перезагрузка страницы — не «вышел»
        self.clock.t += 31
        self.run_async(self.hub.publish(1))  # пауза кончилась — то, что делает таймер «вышел»
        left = naruto_ws.events()[-1]
        self.assertEqual((left["user"]["id"], left["on_asoplay"], left["watching"]), (1, False, None))
        self.assertNotIn(1, self.hub.briefs)

    def test_changed_privacy_is_announced_at_once(self):
        _, naruto_ws = self.connect(2, "Наруто", friends={1})
        sakura, _ = self.connect(1, "Сакура", friends={2})
        self.frame(sakura, type="visible", value=True)
        self.privacy[1] = privacy_rules.Privacy(hide_presence=True)
        self.run_async(self.hub.privacy_changed(1))
        self.assertEqual([e["on_asoplay"] for e in naruto_ws.events()], [True, False])

    def test_a_viewer_who_left_no_longer_receives_and_strangers_are_not_indexed(self):
        naruto, naruto_ws = self.connect(2, "Наруто", friends={1})
        sakura, _ = self.connect(1, "Сакура", friends={2})
        self.run_async(self.hub.leave(naruto))
        self.assertNotIn(1, self.hub.followers)
        self.hub.set_friends(7, frozenset({1}))                          # 7 не на сайте — индекс не растёт
        self.assertNotIn(1, self.hub.followers)
        self.frame(sakura, type="visible", value=True)
        self.assertEqual(naruto_ws.events(), [])

    def test_status_changes_reach_every_tab(self):
        _, guest_ws = self.connect(0, "")
        _, sakura_ws = self.connect(1, "Сакура")
        status = {"ok": True, "sources": ["kodik"], "cooling": []}
        with patch.object(realtime_social, "status_provider", lambda: dict(status)):
            self.run_async(self.hub.broadcast_status())
            self.run_async(self.hub.broadcast_status())
            self.assertEqual(guest_ws.events("status"), [])
            status["cooling"] = ["aniboom"]
            self.run_async(self.hub.broadcast_status())
        for ws in (guest_ws, sakura_ws):
            self.assertEqual(ws.events("status"),
                             [{"type": "status", "status": {"ok": True, "sources": ["kodik"], "cooling": ["aniboom"]}}])

    def test_status_without_binding_fails_clearly(self):
        with patch.object(realtime_social, "status_provider", None):
            with self.assertRaisesRegex(RuntimeError, "realtime_social.status_provider"):
                self.hub.status()

    def test_a_failing_status_keeps_the_last_known_state(self):
        known = {"ok": True, "sources": ["kodik"], "cooling": ["aniboom"]}
        _, ws = self.connect(1, "Сакура")
        with patch.object(realtime_social, "status_provider", lambda: dict(known)):
            self.run_async(self.hub.broadcast_status())
        with patch.object(realtime_social, "status_provider", broken_status), self.assertLogs("asoplay.realtime"):
            self.assertEqual(self.hub.status(), known)
            self.run_async(self.hub.broadcast_status())
        # Ни «всё хорошо, источников нет», ни «всё плохо»: вкладкам ничего не пришло
        self.assertEqual(ws.events("status"), [])

    def test_a_status_failing_from_the_start_says_not_ok(self):
        with patch.object(realtime_social, "status_provider", broken_status), self.assertLogs("asoplay.realtime"):
            self.assertEqual(self.hub.status(), {"ok": False, "sources": [], "cooling": []})

    def test_records_moved_by_the_30_day_rule_reach_only_their_persons_tabs(self):
        _, tab1 = self.connect(1, "Сакура")
        _, tab2 = self.connect(1, "Сакура")
        _, naruto_ws = self.connect(2, "Наруто", friends={1})
        _, guest_ws = self.connect(0, "")
        items = [{"mal_id": 52991, "status": "dropped", "status_source": "auto"}]
        self.run_async(self.hub.lists_changed(1, items))
        for ws in (tab1, tab2):
            self.assertEqual(ws.events("lists"), [{"type": "lists", "items": items}])
        self.assertEqual((naruto_ws.events("lists"), guest_ws.events("lists")), ([], []))

    def test_own_rating_and_dub_reach_every_tab_of_the_person_and_no_one_else(self):
        # Маршруты: после commit — одна часть кадра с полными значениями и activity: вставил ли record_event строку
        told, cursor, conn = [], MagicMock(rowcount=1), MagicMock()
        conn.__enter__.return_value.cursor.return_value = cursor
        with patch.object(ratings, "connect", return_value=conn), patch.object(ratings.as_events, "record"), \
                patch.object(ratings.as_events, "wake"), \
                patch.object(realtime, "personal_changed", side_effect=lambda uid, part: told.append((uid, part))):
            ratings.rating_set(52991, ratings.RatingIn(score=8), {"id": 1})
            cursor.rowcount = 0  # «Убрал оценку» сегодня уже в дневнике: дубль дня
            ratings.rating_clear(52991, {"id": 1})
            ratings.dub_prefs_set(52991, ratings.DubPrefIn(dub_norm="anilibria"), {"id": 1})
        self.assertEqual(told, [(1, {"what": "rating", "mal_id": 52991, "score": 8, "activity": True}),
                                (1, {"what": "rating", "mal_id": 52991, "score": 0, "activity": False}),
                                (1, {"what": "dub", "mal_id": 52991, "dub_norm": "anilibria", "activity": False})])
        # Хаб: кадр — в обе вкладки Сакуры; другу и гостю — нет
        _, tab1 = self.connect(1, "Сакура")
        _, tab2 = self.connect(1, "Сакура")
        _, naruto_ws = self.connect(2, "Наруто", friends={1})
        _, guest_ws = self.connect(0, "")
        self.run_async(self.hub.personal_changed(1, told[0][1]))
        for ws in (tab1, tab2):
            self.assertEqual(ws.events("personal"), [{"type": "personal", **told[0][1]}])
        self.assertEqual((naruto_ws.events("personal"), guest_ws.events("personal")), ([], []))

    def test_logout_and_revoked_sessions_close_their_tabs(self):
        sakura, sakura_ws = self.connect(1, "Сакура")
        naruto, naruto_ws = self.connect(2, "Наруто")
        self.run_async(self.hub.drop_session("s1"))
        self.assertEqual((sakura_ws.closed, naruto_ws.closed), (4001, None))
        with patch.object(realtime.sessions, "is_closed", return_value=True):
            self.run_async(self.hub.check_sessions())
        self.assertEqual(naruto_ws.closed, 4001)

    def test_stop_closes_the_link_cancels_the_background_and_closes_every_tab_with_1012(self):
        _, sakura_ws = self.connect(1, "Сакура")
        _, guest_ws = self.connect(0, "")
        stopped = []

        async def social_stop():
            stopped.append("social")

        async def scenario():
            self.hub.social.stop = social_stop
            loop = asyncio.get_running_loop()
            self.hub._loop, self.hub._check = loop, loop.create_future()
            self.hub._people[1] = loop.create_future()  # сверка сессий Сакуры по событию соцсети
            self.hub._fades[1] = loop.call_later(60, stopped.append, "fade")  # таймер «вышел» Сакуры
            background = (self.hub._people[1], self.hub._check, self.hub._fades[1])  # сверки сессий, таймер
            await self.hub.stop()
            return background
        person, check, fade = self.run_async(scenario())
        self.assertEqual((stopped, person.cancelled(), check.cancelled(), fade.cancelled(), self.hub._fades),
                         (["social"], True, True, True, {}))
        self.assertEqual((sakura_ws.closed, guest_ws.closed), (1012, 1012))  # сервер перезапускается — переподключатся сами
        self.assertEqual((self.hub._people, self.hub._check, self.hub._loop), ({}, None, None))


if __name__ == "__main__":
    unittest.main()
