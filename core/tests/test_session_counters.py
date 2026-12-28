"""
Числа колокольчика из соцсети (core/functions/session_counters.py) и отказы в session_me.get: окончательны только
email_unconfirmed и account_banned — Refused без паузы сессии, в журнале только код, текста отказа (в нём почта) нет ни
в журнале, ни в цепочке исключения; прочее на /me/counters (404 route_not_found, 403 bad_response, client_forbidden,
5xx, 429) — временно и без паузы сессии, окно as_health — только для сети и обслуживания; на /me те же отказы — пауза,
как и было. fetch: отказавшая сессия — в ответ, следующая спрашивается; Gone, Unavailable, сбой, пауза и окно. Кого
спрашивать: сессия с отказом — не раньше REASK, вышедший срок выбрасывается. Без сети.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from core.classes import as_api, as_health
from core.functions import session_counters, session_me, session_people, sessions

EMAIL = "hidden-person@example.test"
LIVE = [("a", "203.0.113.7", "Firefox"), ("b", "203.0.113.8", "Safari")]


class Refusals(unittest.TestCase):
    """Настоящий session_me.get: as_api.call отвечает отказом."""

    def setUp(self):
        for item in (patch.object(session_me, "_paused", {}), patch.object(session_me, "_token", return_value="tok"),
                     patch.object(as_health, "_down_until", [0.0])):
            item.start()
            self.addCleanup(item.stop)

    def get(self, error, path="/me/counters", **kw):
        with patch.object(as_api, "call", side_effect=error):
            return session_me.get("a", path, "203.0.113.7", "Firefox", **kw)

    def test_only_an_unconfirmed_email_and_a_banned_page_are_final(self):
        self.assertEqual(session_counters.FINAL, ("email_unconfirmed", "account_banned"))
        for code in ("email_unconfirmed", "account_banned"):
            with self.subTest(code=code), self.assertLogs("asoplay.as_login", "INFO") as logs, \
                    self.assertRaises(session_me.Refused) as refused:
                self.get(as_api.ASApiError(403, code, f"Confirm {EMAIL} first"), final=session_counters.FINAL, pause=False)
            self.assertEqual(session_me._paused, {})  # /me этой сессии работает дальше
            self.assertNotIn(EMAIL, " ".join(logs.output))
            self.assertTrue(refused.exception.__suppress_context__)  # трассировка не потянет за собой текст отказа
            self.assertNotIn(EMAIL, str(refused.exception))

    def test_every_other_refusal_of_the_counters_is_temporary_and_pauses_nothing(self):
        for status, code in ((404, "route_not_found"), (403, "bad_response"), (403, "client_forbidden"),
                             (500, "server_error"), (502, "bad_response"), (429, "rate_limited"), (422, "invalid")):
            with self.subTest(code=code), self.assertNoLogs("asoplay.as_login"), \
                    self.assertRaises(session_me.Unavailable) as failed:  # в журнал пишет спросивший — первую строку серии
                self.get(as_api.ASApiError(status, code, retry_after=600), final=session_counters.FINAL, pause=False)
            self.assertEqual((failed.exception.retry_after, failed.exception.reason), (600, f"{status} {code}"))
            self.assertEqual((session_me._paused, as_health._down_until[0]), ({}, 0.0))

    def test_a_network_failure_opens_the_window_as_for_me(self):
        with self.assertNoLogs("asoplay.as_login"), self.assertRaises(session_me.Unavailable):
            self.get(as_api.ASApiError(0, "unavailable"), final=session_counters.FINAL, pause=False)
        self.assertEqual(session_me._paused, {})
        self.assertGreater(as_health._down_until[0], time.monotonic())

    def test_on_me_the_same_refusals_still_pause_the_session(self):
        for error in (as_api.ASApiError(403, "email_unconfirmed"), as_api.ASApiError(500, "server_error")):
            session_me._paused.clear()
            with self.subTest(code=error.code), self.assertLogs("asoplay.as_login", "WARNING"), \
                    self.assertRaises(session_me.Unavailable):
                self.get(error, path="/me")
            self.assertIn("a", session_me._paused)

    def test_a_server_error_on_the_counters_leaves_the_person_signed_in(self):
        with patch.object(as_api, "call", side_effect=as_api.ASApiError(500, "server_error")):
            self.assertEqual(session_counters.fetch(LIVE[:1]), (None, [], [(0, "500 server_error", None)]))
        self.assertFalse(session_me.paused("a"))  # /me спросит соцсеть как обычно: человек не станет гостем


class Fetch(unittest.TestCase):
    def setUp(self):
        for item in (patch.object(session_me, "_paused", {}), patch.object(as_health, "_down_until", [0.0])):
            item.start()
            self.addCleanup(item.stop)

    def fetch(self, *answers):
        calls, queue = [], list(answers)

        def get(session, path, ip, agent, *, final=(), pause=True):
            calls.append((session, path, final, pause))
            answer = queue.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer
        with patch.object(session_me, "get", side_effect=get):
            return session_counters.fetch(LIVE), calls

    def test_a_refusing_session_is_reported_and_the_next_one_is_asked(self):
        (found, refused, _), calls = self.fetch(session_me.Refused(403), {"messages": 1, "balance": 5})
        self.assertEqual((found, refused), ({"messages": 1, "notifications": 0, "friend_requests": 0}, ["a"]))
        final = ("email_unconfirmed", "account_banned")
        self.assertEqual(calls, [("a", "/me/counters", final, False), ("b", "/me/counters", final, False)])

    def test_unavailable_and_any_failure_are_temporary_and_reported(self):
        broken = RuntimeError("database is down")
        (found, refused, failures), calls = self.fetch(session_me.Unavailable(600, "429 rate_limited"), broken)
        self.assertEqual((found, refused, len(calls)), (None, [], 2))
        self.assertEqual(failures, [(600, "429 rate_limited", None), (0, "RuntimeError", broken)])

    def test_a_dead_session_is_closed_the_usual_way(self):
        touched = []
        with patch.object(session_people, "forget", side_effect=touched.append), \
                patch.object(sessions, "touch_session", side_effect=lambda s, ip, agent: touched.append(("touch", s))):
            (found, refused, _), _ = self.fetch(session_me.Gone(), {"messages": 4})
        self.assertEqual((touched, found["messages"], refused), (["a", ("touch", "a")], 4, []))

    def test_a_paused_session_or_the_window_asks_nobody(self):
        session_me._paused["a"] = float("inf")
        (found, _, _), calls = self.fetch({"messages": 2})
        self.assertEqual(([c[0] for c in calls], found["messages"]), (["b"], 2))
        as_health._down_until[0] = float("inf")
        self.assertEqual(self.fetch(), ((None, [], []), []))  # никого не спросили — это не сбой

    def test_only_the_three_numbers_are_taken(self):
        self.assertEqual(session_counters.numbers({"messages": 2, "notifications": 5, "friend_requests": 1, "balance": 9}),
                         {"messages": 2, "notifications": 5, "friend_requests": 1})
        self.assertEqual(session_counters.numbers({"messages": -3, "notifications": "7"})["notifications"], 0)
        self.assertIsNone(session_counters.numbers([1, 2]))


class Backoff(unittest.TestCase):
    def setUp(self):
        for item in (patch.object(session_counters, "_failing", {}), patch.object(session_counters, "BACKOFF", 30.0),
                     patch.object(session_counters, "BACKOFF_MAX", 600.0)):
            item.start()
            self.addCleanup(item.stop)

    def test_failures_in_a_row_wait_longer_up_to_the_cap_and_retry_after_comes_first(self):
        failure = [(0, "500 server_error", None)]
        with self.assertLogs("asoplay.realtime", "WARNING") as logs:
            waits = [round(session_counters.failed(7, failure)) for _ in range(7)]
        self.assertEqual(waits, [30, 60, 120, 240, 480, 600, 600])
        self.assertEqual(len(logs.records), 1)  # в журнал — первая строка серии, а не каждая
        self.assertGreater(session_counters.wait(7), 590)
        session_counters.answered(7)
        self.assertEqual(session_counters.wait(7), 0)
        with self.assertLogs("asoplay.realtime", "WARNING"):
            self.assertEqual(round(session_counters.failed(7, [(600, "429 rate_limited", None)])), 600)  # не раньше Retry-After
        session_counters.forget(7)
        self.assertEqual(session_counters._failing, {})


class WhomToAsk(unittest.TestCase):
    def setUp(self):
        for item in (patch.object(session_counters, "_refused", {}), patch.object(session_counters, "REASK", 60.0)):
            item.start()
            self.addCleanup(item.stop)
        tab = lambda cid, session: SimpleNamespace(session=session, ip="203.0.113.7", ws=SimpleNamespace(headers={}))
        self.hub = SimpleNamespace(by_user={7: {1, 2, 3}}, conns={1: tab(1, "a"), 2: tab(2, "a"), 3: tab(3, "b")})

    def test_a_refused_session_waits_for_reask_and_an_expired_refusal_is_dropped(self):
        self.assertEqual(sorted(s for s, _, _ in session_counters.live(self.hub, 7)), ["a", "b"])  # без повторов
        wait = session_counters.refused(7, ["a"])
        self.assertGreater(wait, 59)
        self.assertEqual([s for s, _, _ in session_counters.live(self.hub, 7)], ["b"])
        session_counters._refused[7]["a"] = time.monotonic() - 1  # срок вышел
        self.assertIsNone(session_counters.refused(7))  # ожидание не бывает нулём — иначе переспрос без конца
        self.assertNotIn(7, session_counters._refused)
        self.assertEqual(sorted(s for s, _, _ in session_counters.live(self.hub, 7)), ["a", "b"])


if __name__ == "__main__":
    unittest.main()
