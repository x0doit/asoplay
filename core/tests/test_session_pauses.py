"""
Пауза одной сессии и одного профиля вместо общего окна (core/functions/session_me.py, core/classes/as_health.py,
accounts.py): отказ по одной сессии (5xx, 429, 422) или одному профилю не делает гостями остальных; invalid_client —
проверка одними ключами: ключи работают — токен чужой, сессия закрыта; не работают — настройка, окно, никого не
закрывают; фоновые вызовы идут с адресом и браузером человека из его сессии. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import time
import unittest
from collections import OrderedDict
from unittest.mock import patch

from core.classes import accounts, as_api, as_health, as_sessions, as_tokens
from core.functions import session_me, session_people, sessions
from core.tests.test_session_people import ME
from core.tests.thread_waits import HOLD, WAIT, joined


class Pauses(unittest.TestCase):
    def setUp(self):
        self.calls, self.deleted = [], []
        self.answers = {}  # (путь, токен или None) → ответ или исключение; по умолчанию — ME

        def call(method, path, *, token=None, user_ip="", user_agent="", **kw):
            self.calls.append((path, token, user_ip, user_agent))
            answer = self.answers.get((path, token), ME if path == "/me" else {"items": []})
            if isinstance(answer, Exception):
                raise answer
            return answer
        for item in (patch.object(session_people, "_memory", OrderedDict()), patch.object(session_people, "_flights", {}),
                     patch.object(session_people, "readable", return_value=True),
                     patch.object(as_health, "_down_until", [0.0]), patch.object(as_health, "_keys", [None, float("-inf")]),
                     patch.object(session_me, "_paused", {}),
                     patch.object(accounts, "_people", OrderedDict()), patch.object(accounts, "_ids", OrderedDict()),
                     patch.object(accounts, "_retry", {}),
                     patch.object(as_api, "call", side_effect=call),
                     patch.object(as_sessions, "access_token", side_effect=lambda s, ip, ua, stale=None, strict=False: s),
                     patch.object(as_tokens, "state", return_value="ok"),
                     patch.object(as_tokens, "delete", side_effect=self.deleted.append)):
            item.start()
            self.addCleanup(item.stop)

    def test_one_session_s_refusal_pauses_only_that_session(self):
        for code, status in (("error", 500), ("rate_limited", 429), ("validation_failed", 422)):
            self.answers[("/me", f"bad-{code}")] = as_api.ASApiError(status, code)
            with self.assertLogs("asoplay.as_login", "WARNING"), self.assertRaises(session_people.Unavailable):
                session_people.get(f"bad-{code}", 7)
            self.assertFalse(as_health.down())  # окно для всех закрыто
            self.assertEqual(session_people.get("good", 7)["id"], 7)  # другой человек — как обычно
            session_people.forget("good")
            asked = len(self.calls)
            with self.assertRaises(session_people.Unavailable):
                session_people.get(f"bad-{code}", 7)  # пауза RETRY: без запроса
            self.assertEqual(len(self.calls), asked)

    def test_a_token_of_another_client_closes_only_that_session(self):
        self.answers[("/me", "foreign")] = as_api.ASApiError(401, "invalid_client")
        with self.assertLogs("asoplay", "WARNING"), self.assertRaises(session_people.Gone):
            session_people.get("foreign", 7)  # ключи одни работают (/users?ids=1 ответил) — токен чужой
        self.assertEqual(self.deleted, ["foreign"])
        self.assertIn(("/users?ids=1", None, "", ""), self.calls)
        self.assertFalse(as_health.down())

    def test_an_old_keys_work_is_not_trusted_and_an_unclear_probe_closes_nobody(self):
        as_health._keys[:] = [True, time.monotonic() - 1]  # «работают» — минуту назад, до смены секрета в панели
        self.answers[("/me", "s")] = as_api.ASApiError(401, "invalid_client")
        for code, status in (("rate_limited", 429), ("error", 500), ("bad_response", 502)):
            self.answers[("/users?ids=1", None)] = as_api.ASApiError(status, code)
            session_me._paused.clear()
            with self.assertLogs("asoplay", "WARNING"), self.assertRaises(session_people.Unavailable):
                session_people.get("s", 7)  # проба после отказа ничего не доказала — пауза, а не закрытие
        self.assertEqual(self.deleted, [])
        self.assertEqual(len([c for c in self.calls if c[0] == "/users?ids=1"]), 3)  # каждый раз — новая проба
        self.assertEqual(as_health._keys[0], True)  # неясный ответ пробы не запоминается

    def test_one_key_probe_at_a_time(self):
        import threading
        release, entered = threading.Event(), []

        class Probe:
            """as_health._probe: настоящий замок, вход записан до захвата — признак «проба ждёт очереди»."""
            lock = threading.Lock()

            def __enter__(self):
                entered.append(threading.current_thread().name)
                self.lock.acquire()

            def __exit__(self, *exc):
                self.lock.release()

        def slow(method, path, **kw):
            self.calls.append((path,))
            release.wait(HOLD)
            return {"items": []}
        with patch.object(as_api, "call", side_effect=slow), patch.object(as_health, "_probe", Probe()):
            answers = []
            probes = [threading.Thread(target=lambda: answers.append(as_health.keys_work())) for _ in range(4)]
            for probe in probes:
                probe.start()
            try:
                deadline = time.monotonic() + WAIT  # признак, а не часы (З19.3): все четыре у замка, первая — в пробе
                while not (len(entered) == 4 and len(self.calls) == 1):
                    self.assertLess(time.monotonic(), deadline, f"at the lock {len(entered)}, calls {len(self.calls)}")
                    time.sleep(0.01)
            finally:  # и без признака: иначе пробы проснутся в следующей проверке и запишут в её as_health._keys
                release.set()
                joined(self, probes)
        self.assertEqual((len(self.calls), answers), (1, [True] * 4))

    def test_a_profile_refused_for_the_keys_checks_them_and_opens_the_window(self):
        self.answers[("/users/7", None)] = as_api.ASApiError(401, "invalid_client")
        self.answers[("/users?ids=1", None)] = as_api.ASApiError(401, "invalid_client")
        with self.assertLogs("asoplay", "WARNING"), self.assertRaises(accounts.Unavailable):
            accounts.resolve_handle("profile7")
        self.assertTrue(as_health.down())  # дальше гости не выбивают предел соцсети: в окне никого не спрашивают

    def test_rejected_client_keys_log_out_nobody_and_open_the_window(self):
        self.answers[("/me", "s")] = as_api.ASApiError(401, "invalid_client")
        self.answers[("/users?ids=1", None)] = as_api.ASApiError(401, "invalid_client")
        with self.assertLogs("asoplay", "WARNING") as logs, self.assertRaises(session_people.Unavailable):
            session_people.get("s", 7)
        self.assertEqual(self.deleted, [])
        self.assertTrue(any("client keys" in line and "ERROR" in line for line in logs.output))
        self.assertTrue(as_health.down())  # настройка: всем — память или гость, без запросов
        self.assertFalse(as_health.keys_work())  # и ключи заново не проверяются минуту
        self.assertEqual(len([c for c in self.calls if c[0] == "/users?ids=1"]), 1)

    def test_one_profile_s_refusal_pauses_only_that_profile(self):
        self.answers[("/users/7", None)] = as_api.ASApiError(500, "error")
        self.answers[("/users/8", None)] = {"id": 8, "first_name": "Наруто", "alias": "naruto"}
        with self.assertLogs("asoplay.profile", "WARNING"), self.assertRaises(accounts.Unavailable):
            accounts.resolve_handle("profile7")
        self.assertFalse(as_health.down())
        self.assertEqual(accounts.resolve_handle("profile8")["handle"], "naruto")  # другой профиль — как обычно
        asked = len(self.calls)
        with self.assertRaises(accounts.Unavailable):
            accounts.resolve_handle("profile7")  # пауза RETRY: без запроса
        self.assertEqual(len(self.calls), asked)

    def test_a_retry_after_stretches_the_window_up_to_five_minutes(self):
        as_health.mark_down(retry_after=120)
        self.assertGreater(as_health._down_until[0] - time.monotonic(), 100)
        as_health.mark_down(retry_after=10_000)
        self.assertLessEqual(as_health._down_until[0] - time.monotonic(), 300)

    def test_background_calls_carry_the_person_s_address_and_browser(self):
        seen = []
        with patch.object(sessions, "_owner", return_value=(7, "203.0.113.7", "Firefox/131")), \
                patch.object(as_sessions, "access_token",
                             side_effect=lambda s, ip, ua, stale=None, strict=False: seen.append((ip, ua)) or "t1"):
            self.assertFalse(sessions.is_closed("s" * 64))  # сверка вкладок — без запроса человека
        self.assertEqual(seen, [("203.0.113.7", "Firefox/131")])  # обновление токена — с его адресом
        self.assertEqual(self.calls[-1][2:], ("203.0.113.7", "Firefox/131"))  # и /me тоже


if __name__ == "__main__":
    unittest.main()
