"""
Человек сессии — из GET /me соцсети (core/functions/session_people.py, sessions.py, realtime_social.py): первый — из
ответа входа; моложе 10 минут — из памяти; истёк или не принят токен — повтор с сохранённым или обновлённым; связи нет
или обновление ответило мёртвым кодом — сессия и её вкладки закрываются; бан — все сессии; соцсеть не ответила —
прошлый ответ, а без него — гость, сессия остаётся; profile_info — кадр me только его вкладкам, своей задачей. Гонки,
окно «соцсеть лежит» и один запрос на сессию — test_session_races.py. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import time
import unittest
from collections import OrderedDict
from unittest.mock import patch

from fastapi import HTTPException
from starlette.requests import Request

from core.api.sections import auth as auth_routes
from core.classes import accounts, as_api, as_health, as_sessions, as_tokens
from core.functions import realtime, realtime_social, session_me, session_people, sessions
from core.tests.as_events.lib import FakeConn
from core.tests.test_as_realtime import FakeWS

ME = {"id": 7, "first_name": "Сакура", "last_name": "Харуно", "alias": "sakura", "email": "sakura@example.com",
      "avatar": {"small": "https://as.test/50_a.jpg", "medium": "https://as.test/100_a.jpg"}, "banned": False}


REVOKE = sessions.revoke_user_sessions  # настоящая: проверки сессий подменяют её в setUp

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
        self.answers = [dict(ME, deleted=True, restore_until=1827000000)]  # /me удалённому открыт, AsoPlay — нет
        with self.assertRaises(session_people.Gone) as gone:
            session_people.get("s", 7)
        self.assertEqual((gone.exception.banned, gone.exception.deleted), (False, True))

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
        self.closed, self.revoked, self.reasons = [], [], []
        for item in (patch.object(sessions, "_owner", return_value=(7, "203.0.113.7", "Firefox")),
                     patch.object(sessions, "on_closed",
                                  lambda s, reason: (self.closed.append(s), self.reasons.append(reason))),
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
        self.assertEqual(self.reasons, [""] * 3)

    def test_a_deleted_account_closes_every_session_and_its_tabs_say_why(self):
        with patch.object(session_people, "get", side_effect=session_people.Gone(deleted=True)), \
                self.assertLogs("asoplay.as_login"):
            self.assertIsNone(sessions.touch_session("s" * 64))
        self.assertEqual((self.revoked, self.closed), ([], ["s" * 64, "b" * 64]))
        self.assertEqual(self.reasons, ["account_deleted"] * 2)
        sessions.revoke_user_sessions.assert_called_once_with(7, log_out=True)  # и выход из его сессий в соцсети

    def test_a_deleted_account_leaves_the_social_network_before_its_rows_go(self):
        conn = FakeConn(lambda sql, params: ([("s" * 64,), ("b" * 64,)], 2) if sql.startswith("SELECT") else ([], 1))
        logged_out = []  # (сессия, сколько запросов к базе было до выхода)
        with patch.object(sessions, "connect", return_value=conn), \
                patch.object(as_sessions, "end_session", side_effect=lambda s: logged_out.append((s, len(conn.sql)))):
            self.assertEqual(REVOKE(7, log_out=True), ["s" * 64, "b" * 64])
        self.assertEqual(logged_out, [("s" * 64, 1), ("b" * 64, 1)])  # выход — после выбора, до UPDATE и DELETE
        self.assertEqual([sql.split()[0] for sql, _ in conn.sql], ["SELECT", "SELECT", "UPDATE", "DELETE"])
        with patch.object(sessions, "connect", return_value=FakeConn()), \
                patch.object(as_sessions, "end_session") as end:
            REVOKE(7)  # бан и событие account_deleted: соцсеть снимает свои сессии сама — без выхода
        end.assert_not_called()

    def test_unknown_is_told_apart_from_a_guest_in_auth_me(self):
        request = Request({"type": "http", "method": "GET", "path": "/auth/me", "headers": [],
                           "client": ("203.0.113.7", 1)})
        cases = [(session_people.Unavailable(), (None, True)), (HTTPException(503, "db"), (None, True)),
                 (None, (None, False)), (ME, (ME, False))]
        for outcome, expected in cases:
            mode = {"side_effect": outcome} if isinstance(outcome, Exception) else {"return_value": outcome}
            with patch.object(sessions, "touch_session", **mode):
                self.assertEqual(sessions.session_state("s" * 64), expected, outcome)
                me = auth_routes.auth_me(request, "s" * 64)
            self.assertEqual(me.get("unavailable", False), expected[1], me)  # «не знаем» — не выход
            self.assertEqual(me["authenticated"], expected[0] is not None)
        self.assertEqual(sessions.session_state(None), (None, False))  # cookie нет — гость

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
