"""
Человек сессии на гонках и при медленной соцсети (core/functions/session_people.py, session_me.py): прежний токен,
не принятый после обновления, — повтор с сохранённым, связь цела; /me — один на сессию, у кого есть память — не ждёт;
profile_info ждёт запрос в пути и спрашивает сам; общее окно — только от сбоя транспорта; связь, которая не
расшифровывается, никого не выкидывает. Паузы одной сессии и одного профиля, ключи клиента — test_session_pauses.py.
Без сети и без базы.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import threading
import time
import unittest
from collections import OrderedDict
from unittest.mock import patch

from core.classes import accounts, as_api, as_health, as_sessions, as_tokens
from core.functions import session_me, session_people, sessions
from core.tests.test_session_people import ME
from core.tests.thread_waits import Waits


class Races(unittest.TestCase):
    def setUp(self):
        self.calls, self.waits = [], Waits()  # ожидания session_people по потокам — признак «ждёт /me в пути»
        for item in (patch.object(session_people, "_memory", OrderedDict()), patch.object(session_people, "_flights", {}),
                     patch.object(session_people, "threading", self.waits.threading),
                     patch.object(session_people, "time", self.waits.time),
                     patch.object(session_people, "readable", return_value=True),
                     patch.object(as_health, "_down_until", [0.0]), patch.object(as_health, "_keys", [None, float("-inf")]),
                     patch.object(session_me, "_paused", {}), patch.object(session_me, "_locked_logged", [float("-inf")]),
                     patch.object(accounts, "_people", OrderedDict()), patch.object(accounts, "_ids", OrderedDict()),
                     patch.object(accounts, "_retry", {}),
                     patch.object(as_tokens, "state", return_value="ok"),
                     patch.object(as_tokens, "delete", side_effect=AssertionError("the link must stay"))):
            item.start()
            self.addCleanup(item.stop)

    def wait_then_release(self, names, release, threads, limit=30.0):
        """Ждать, пока потоки names не начнут ждать в session_people, не дольше limit секунд (под нагрузкой потоки
        приходят позже часов проверки, З19.3), затем отпустить release и дождаться threads — и когда признак не
        пришёл: иначе потоки проснутся в следующей проверке и запишут в её память. Живые через limit секунд после
        release — провал: предел — сторож (З19), на зелёном прогоне он не ждёт."""
        deadline = time.monotonic() + limit
        try:
            while not set(names) <= (seen := {thread for thread, _ in self.waits.asked}):
                if time.monotonic() > deadline:
                    self.fail(f"no sign in {limit} s: waiting {sorted(seen & set(names))} of {sorted(names)}")
                time.sleep(0.01)
        finally:
            release.set()
            until = time.monotonic() + limit  # один срок на все потоки, а не limit на каждый
            for thread in threads:
                thread.join(max(0.0, until - time.monotonic()))
            alive = [thread.name for thread in threads if thread.is_alive()]
            if alive:
                self.fail(f"threads still running {limit} s after release: {alive}")

    def slow_me(self):
        """/me, который отвечает, только когда тест отпустит: (started, release, call)."""
        started, release = threading.Event(), threading.Event()

        def slow(method, path, **kw):
            self.calls.append(path)
            started.set()
            release.wait(5)
            return dict(ME, first_name=f"Новое{len(self.calls)}")
        return started, release, slow

    def test_a_token_replaced_by_a_parallel_refresh_is_retried_with_the_stored_one(self):
        def access_token(session, ip, ua, stale=None, strict=False):
            return "t2" if stale else "t1"  # параллельный запрос уже обновил: соцсеть заменила t1 на месте

        def call(method, path, *, token=None, **kw):
            self.calls.append(token)
            if token == "t1":
                raise as_api.ASApiError(401, "unauthorized")  # тот же код, что у завершённой сессии
            return ME
        with patch.object(as_sessions, "access_token", side_effect=access_token), \
                patch.object(as_api, "call", side_effect=call):
            self.assertEqual(session_people.get("s", 7)["id"], 7)
        self.assertEqual(self.calls, ["t1", "t2"])  # связь не удалена (as_tokens.delete упал бы), человек на месте

    def test_while_me_is_in_flight_a_tab_with_memory_does_not_wait(self):
        session_people.put("s", accounts.person(ME, email=True))
        found, at = session_people._memory["s"]
        session_people._memory["s"] = (found, at - session_people.FRESH - 1)
        started, release, slow = self.slow_me()
        answers, seen, waits = [], [], Waits()
        with patch.object(as_sessions, "access_token", return_value="t1"), \
                patch.object(as_api, "call", side_effect=slow), \
                patch.object(session_people, "threading", waits.threading), \
                patch.object(session_people, "time", waits.time):
            leader = threading.Thread(target=lambda: answers.append(session_people.get("s", 7)["name"]))
            leader.start()
            started.wait(5)
            # Признаки, а не часы (З19.3): вкладка с памятью отвечает, пока /me ещё держит ответ, и не ждёт ни на чём
            tab = threading.Thread(target=lambda: seen.append(session_people.get("s", 7)["name"]), name="tab")
            tab.start()
            tab.join(5)                                         # страховка: вкладка, которая ждёт /me, не висит
            answered_first = not tab.is_alive()
            release.set()
            leader.join(5)
            tab.join(5)
        self.assertTrue(answered_first)                         # ответила, пока /me ещё в пути
        tab_waits = [limit for thread, limit in waits.asked if thread == "tab"]
        self.assertEqual((seen, tab_waits), (["Сакура Харуно"], []))  # из памяти, без событий, условий и sleep
        self.assertEqual((self.calls, answers), (["/me"], ["Новое1 Харуно"]))

    def test_tabs_without_memory_wait_for_the_one_me_in_flight(self):
        started, release, slow = self.slow_me()
        answers = []
        with patch.object(as_sessions, "access_token", return_value="t1"), patch.object(as_api, "call", side_effect=slow):
            tabs = [threading.Thread(target=lambda: answers.append(session_people.get("n", 7)["name"]), name=f"tab{n}")
                    for n in range(3)]
            tabs[0].start()
            started.wait(5)
            for tab in tabs[1:]:
                tab.start()
            self.wait_then_release(("tab1", "tab2"), release, tabs)  # обе ждут /me первой, а не пришли к готовой памяти
        self.assertEqual((self.calls, answers), (["/me"], ["Новое1 Харуно"] * 3))  # один запрос на всех

    def test_tabs_waiting_for_the_me_in_flight_hear_that_the_account_was_deleted(self):
        started, release = threading.Event(), threading.Event()
        outcomes = []

        def deleted(method, path, **kw):
            self.calls.append(path)
            started.set()
            release.wait(5)
            return dict(ME, deleted=True, restore_until=1827000000)

        def tab():
            try:
                session_people.get("n", 7)
            except session_people.Gone as gone:
                outcomes.append((gone.banned, gone.deleted))
        with patch.object(as_sessions, "access_token", return_value="t1"), \
                patch.object(as_api, "call", side_effect=deleted):
            tabs = [threading.Thread(target=tab, name=f"tab{n}") for n in range(3)]
            tabs[0].start()
            started.wait(5)
            for t in tabs[1:]:
                t.start()
            self.wait_then_release(("tab1", "tab2"), release, tabs)
        self.assertEqual((self.calls, outcomes), (["/me"], [(False, True)] * 3))  # ждавшие узнают то же, что спросивший

    def test_profile_info_waits_for_the_me_in_flight_and_asks_again(self):
        started, release, slow = self.slow_me()
        answers = []
        with patch.object(as_sessions, "access_token", return_value="t1"), patch.object(as_api, "call", side_effect=slow), \
                patch.object(sessions, "_owner", return_value=(7, "203.0.113.7", "Firefox")):
            leader = threading.Thread(target=lambda: session_people.get("s" * 64, 7))
            leader.start()
            started.wait(5)  # этот /me ушёл до изменения
            refresh = threading.Thread(target=lambda: answers.append(sessions.refresh_person(7, ["s" * 64])),
                                       name="refresh")
            refresh.start()
            self.wait_then_release(("refresh",), release, [leader, refresh])  # ждёт /me в пути, а не пришёл после
        self.assertEqual(self.calls, ["/me", "/me"])  # дождался чужого и спросил сам
        self.assertEqual(answers[0]["name"], "Новое2 Харуно")  # разослан ответ после изменения, а не прежний

    def test_after_a_transport_failure_nobody_asks_the_social_network_for_a_while(self):
        def down(method, path, **kw):
            self.calls.append(path)
            raise as_api.ASApiError(503, "unavailable")
        with patch.object(as_sessions, "access_token", return_value="t1"), patch.object(as_api, "call", side_effect=down), \
                self.assertLogs("asoplay", "WARNING"):
            with self.assertRaises(session_people.Unavailable):
                session_people.get("s", 7)
            self.assertTrue(as_health.down())
            for _ in range(3):
                with self.assertRaises(session_people.Unavailable):
                    session_people.get("other", 7)  # окно: гость сразу, без тайм-аута
                with self.assertRaises(accounts.Unavailable):
                    accounts.resolve_handle("profile7")  # то же окно у открытых профилей
            self.assertEqual(self.calls, ["/me"])
            as_health._down_until[0] = time.monotonic() - 1  # окно прошло — спрашивает снова
            with self.assertRaises(accounts.Unavailable):
                accounts.resolve_handle("profile7")
        self.assertEqual(self.calls, ["/me", "/users/7"])

    def test_a_link_that_does_not_decrypt_logs_nobody_out(self):
        with patch.object(as_sessions, "access_token", return_value=None), \
                patch.object(as_tokens, "state", return_value="locked"), \
                patch.object(sessions, "_owner", return_value=(7, "203.0.113.7", "Firefox")), \
                patch.object(sessions, "revoke_session", side_effect=AssertionError("must not close")), \
                self.assertLogs("asoplay.as_login", "ERROR") as logs:
            self.assertFalse(sessions.is_closed("s" * 64))
            self.assertFalse(sessions.is_closed("s" * 64))
        self.assertEqual(len([line for line in logs.output if "AV_TOKEN_KEY" in line]), 1)  # не чаще раза в минуту
        self.assertFalse(as_health.down())  # это настройка, а не сбой соцсети


if __name__ == "__main__":
    unittest.main()
