"""
Человек сессии — из GET /me соцсети (core/functions/session_people.py, sessions.py, realtime_social.py): первый — из
ответа входа; моложе 10 минут — из памяти; истёк или не принят токен — повтор с сохранённым или обновлённым; связи нет
или обновление ответило мёртвым кодом — сессия и её вкладки закрываются; бан — все сессии; соцсеть не ответила —
прошлый ответ, а без него — гость, сессия остаётся; profile_info — кадр me только его вкладкам, своей задачей. Гонки,
окно «соцсеть лежит» и один запрос на сессию — test_session_races.py. Без сети и без базы.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import time
import unittest
from collections import OrderedDict
from unittest.mock import patch

from core.classes import accounts, as_api, as_health, as_sessions, as_tokens
from core.functions import realtime, realtime_social, session_me, session_people, sessions
from core.tests.test_as_realtime import FakeWS

ME = {"id": 7, "first_name": "Сакура", "last_name": "Харуно", "alias": "sakura", "email": "sakura@example.com",
      "avatar": {"small": "https://as.test/50_a.jpg", "medium": "https://as.test/100_a.jpg"}, "banned": False}


class Base(unittest.TestCase):
    """Соцсеть подменена: /me отвечает из answers по очереди, токены — t1, после обновления t2; связь цела."""
    def setUp(self):
        self.calls, self.answers, self.ended = [], [], []
        self.state = "ok"

        def call(method, path, **kw):
            self.calls.append((path, kw.get("token")))
            answer = self.answers.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer
        for item in (patch.object(session_people, "_memory", OrderedDict()), patch.object(session_people, "_flights", {}),
                     patch.object(session_people, "readable", return_value=True),
                     patch.object(as_health, "_down_until", [0.0]), patch.object(as_health, "_keys", [None, float("-inf")]),
                     patch.object(session_me, "_paused", {}), patch.object(session_me, "_locked_logged", [float("-inf")]),
                     patch.object(as_api, "call", side_effect=call),
                     patch.object(as_sessions, "access_token",
                                  side_effect=lambda s, ip, ua, stale=None, strict=False: "t2" if stale else "t1"),
                     patch.object(as_tokens, "state", side_effect=lambda s: self.state),
                     patch.object(as_tokens, "delete", side_effect=AssertionError("the link must stay")),
                     patch.object(as_sessions, "end_session", lambda s, ip, ua: self.ended.append(s))):
            item.start()
            self.addCleanup(item.stop)

    def age(self, session="s", seconds=session_people.FRESH + 1):
        """Память сессии старше на seconds."""
        found, at = session_people._memory[session]
        session_people._memory[session] = (found, at - seconds)


class Person(Base):
    def test_the_first_person_comes_from_the_sign_in_answer(self):
        found = session_people.remember("s", ME)
        self.assertEqual(session_people.get("s", 7), found)
        self.assertEqual(self.calls, [])
        self.assertEqual((found["name"], found["handle"], found["avatar_small"], found["email"]),
                         ("Сакура Харуно", "sakura", "https://as.test/50_a.jpg", "sakura@example.com"))
        self.assertNotIn("login", found)
        self.assertNotIn("email", accounts.person(ME))  # почта — только в ответ самому человеку

    def test_an_expired_or_rejected_token_is_refreshed_once_and_asked_again(self):
        for code in ("token_expired", "unauthorized"):
            self.answers = [as_api.ASApiError(401, code), ME]
            session_people.forget("s")
            self.assertEqual(session_people.get("s", 7)["id"], 7)
        self.assertEqual(self.calls, [("/me", "t1"), ("/me", "t2")] * 2)

    def test_no_link_or_a_refresh_that_answered_dead_is_gone(self):
        self.state = "none"
        with patch.object(as_sessions, "access_token", return_value=None), self.assertRaises(session_people.Gone):
            session_people.get("s", 7)
        self.answers = [as_api.ASApiError(401, "unauthorized")]
        with patch.object(as_sessions, "access_token",
                          side_effect=lambda s, ip, ua, stale=None, strict=False: None if stale else "t1"), \
                self.assertRaises(session_people.Gone) as gone:
            session_people.get("s", 7)  # обновление ответило мёртвым кодом и само удалило связь
        self.assertFalse(gone.exception.banned)

    def test_another_person_or_a_banned_page(self):
        self.answers = [dict(ME, id=8)]
        with self.assertLogs("asoplay.as_login", "WARNING"), self.assertRaises(session_people.Gone):
            session_people.get("s", 7)
        self.assertEqual(self.ended, ["s"])  # чужая связь отозвана
        self.answers = [dict(ME, banned=True)]
        with self.assertRaises(session_people.Gone) as gone:
            session_people.get("s", 7)
        self.assertTrue(gone.exception.banned)

    def test_an_outage_keeps_the_last_person_and_without_one_the_request_is_a_guest_s(self):
        self.answers = [as_api.ASApiError(503, "unavailable")]
        with self.assertLogs("asoplay.as_login", "WARNING"), self.assertRaises(session_people.Unavailable):
            session_people.get("s", 7)
        self.assertTrue(as_health.down())  # сеть — общий сбой: окно для всех
        as_health._down_until[0] = 0.0
        session_people.remember("s", ME)
        self.age()
        with patch.object(as_sessions, "access_token", side_effect=as_api.ASApiError(500, "error")), \
                self.assertLogs("asoplay.as_login", "WARNING"):  # обновление не вышло, связь цела: пауза этой сессии
            self.assertEqual(session_people.get("s", 7)["id"], 7)
        self.assertFalse(as_health.down())  # отказ по одной сессии окно для всех не открывает
        with patch.object(session_people, "readable", return_value=False):
            self.assertEqual(session_people.get("s", 7)["id"], 7)
            with self.assertRaises(session_people.Unavailable):
                session_people.get("other", 7)
        self.assertEqual(len(self.calls), 1)


class Sessions(Base):
    def setUp(self):
        super().setUp()
        self.closed, self.revoked = [], []
        for item in (patch.object(sessions, "_owner", return_value=(7, "203.0.113.7", "Firefox")),
                     patch.object(sessions, "on_closed", self.closed.append),
                     patch.object(sessions, "revoke_session", self.revoked.append),
                     patch.object(sessions, "revoke_user_sessions", return_value=["s" * 64, "b" * 64])):
            item.start()
            self.addCleanup(item.stop)

    def test_a_gone_session_is_closed_with_its_tabs_and_a_ban_closes_all(self):
        with patch.object(session_people, "get", side_effect=session_people.Gone()), self.assertLogs("asoplay.as_login"):
            self.assertIsNone(sessions.touch_session("s" * 64))
        self.assertEqual((self.revoked, self.closed), (["s" * 64], ["s" * 64]))
        with patch.object(session_people, "get", side_effect=session_people.Gone(banned=True)), \
                self.assertLogs("asoplay.as_login"):
            self.assertIsNone(sessions.touch_session("s" * 64))
        self.assertEqual(self.closed, ["s" * 64, "s" * 64, "b" * 64])

    def test_an_outage_never_closes_tabs(self):
        with patch.object(session_people, "get", side_effect=session_people.Unavailable()):
            self.assertFalse(sessions.is_closed("s" * 64))
            self.assertEqual(sessions.closed_among(["s" * 64, "x" * 64]), [])
        with patch.object(sessions, "_owner", return_value=None):
            self.assertEqual(sessions.closed_among(["s" * 64, "x" * 64]), ["s" * 64, "x" * 64])
        self.assertEqual(self.closed, [])

    def test_refresh_person_asks_through_a_live_session_and_shares_the_answer(self):
        for name in ("s" * 64, "x" * 64):
            session_people.remember(name, ME)
        self.answers = [dict(ME, first_name="Новое")]
        self.assertEqual(sessions.refresh_person(7, ["s" * 64])["name"], "Новое Харуно")
        self.assertEqual(session_people.get("x" * 64, 7)["name"], "Новое Харуно")  # и в другую сессию
        self.assertEqual(len(self.calls), 1)

    def test_a_failed_refresh_keeps_the_old_person_and_sends_nothing(self):
        session_people.remember("s" * 64, ME)
        self.answers = [as_api.ASApiError(429, "rate_limited")]
        with self.assertLogs("asoplay.as_login", "WARNING"):
            self.assertIsNone(sessions.refresh_person(7, ["s" * 64]))
        self.assertEqual(session_people.get("s" * 64, 7)["name"], "Сакура Харуно")  # прежний — пока соцсеть лежит
        self.assertFalse(session_people.fresh("s" * 64))  # но устаревший: после окна спросит снова


class ProfileInfo(unittest.TestCase):
    def setUp(self):
        self.hub = realtime.Hub()
        self.ws = {uid: FakeWS() for uid in (7, 8)}
        for uid, ws in self.ws.items():
            self.hub.join(ws, {"id": uid, "name": f"user{uid}", "avatar": None, "profile_path": f"/@u{uid}"}, f"s{uid}", "")
        self.found = accounts.person(dict(ME, first_name="Новое"), email=True)
        for item in (patch.object(realtime_social, "status_provider", lambda: {"ok": True}),
                     patch.object(accounts, "_people", OrderedDict({7: ({"id": 7}, time.monotonic())}))):
            item.start()
            self.addCleanup(item.stop)

    def event(self, data):
        """Кадр соцсети и всё, что он запустил своей задачей."""
        async def run():
            await self.hub.on_social_event("profile_info", data, [7])
            await asyncio.gather(*list(self.hub._background))
        asyncio.run(run())

    def test_the_person_s_own_tabs_get_the_me_frame_and_friends_get_the_new_name(self):
        with patch.object(sessions, "refresh_person", return_value=self.found) as refresh:
            self.event({"user_id": 7, "changed": ["name"]})
        refresh.assert_called_once_with(7, ["s7"])
        self.assertEqual(self.ws[7].sent, [{"type": "me", "user": self.found}])
        self.assertEqual(self.ws[8].sent, [])  # почта и кадр — только ему самому
        self.assertEqual(self.hub.briefs[7]["name"], "Новое Харуно")
        self.assertNotIn("email", self.hub.briefs[7])
        self.assertNotIn(7, accounts._people)  # открытый профиль спросит соцсеть заново

    def test_other_changes_are_not_the_header_s_business(self):
        with patch.object(sessions, "refresh_person") as refresh:
            self.event({"user_id": 7, "changed": ["anime"]})
            self.event({"user_id": "7", "changed": ["name"]})
        refresh.assert_not_called()
        self.assertEqual(self.ws[7].sent, [])


if __name__ == "__main__":
    unittest.main()
