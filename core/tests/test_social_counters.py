"""
Числа колокольчика Anime Social (core/functions/social_counters.py): всплеск событий — один запрос, кадр — только
вкладкам этого человека и только при изменении, без баланса; событие во время запроса — ещё запрос после ответа, тоже
не раньше DELAY после события; запросов разом — не больше PARALLEL; снятый таймер отменён; окно и пауза — без запросов,
потом догон; сбой — человек отмечен и догоняется; переподключение связи — догон всех с вкладками; мёртвая сессия
закрывается обычным путём; без входа через соцсеть — ничего. Перерывы и отказы — test_social_counters_breaks.py.
Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import threading
import time
import unittest
from unittest.mock import patch

from core.classes import as_health, as_sessions
from core.functions import session_counters, session_me, session_people, sessions, social_counters as counters
from core.tests.counters_harness import N2, Base, Limit


class Counters(Base):
    async def test_a_burst_is_one_request_and_the_frame_goes_only_to_the_person_without_balance(self):
        self.hub.tab(7, 1), self.hub.tab(7, 2), self.hub.tab(8, 3)
        for _ in range(3):
            counters.changed(self.hub, [7])
        await self.idle()
        self.assertEqual(self.calls, [("s7", "/me/counters", "203.0.113.7", "Firefox")])
        expected = {"type": "counters", "messages": 2, "notifications": 5, "friend_requests": 1}
        self.assertEqual(self.hub.sent, [(1, expected), (2, expected)])  # человеку 8 — ничего, баланса нет

    async def test_an_event_during_the_request_asks_again_after_it_and_only_changes_are_sent(self):
        self.hub.tab(7, 1)
        self.gate, self.answers = threading.Event(), [{"messages": 2, "notifications": 5, "friend_requests": 1}, N2, N2]
        counters.changed(self.hub, [7])
        await self.until(lambda: len(self.calls) == 1)  # первый запрос в пути: его держат ворота
        counters.changed(self.hub, [7])  # к нему не присоединяется: ответ мог собраться до изменения
        self.gate.set()
        await self.idle()
        self.assertEqual(len(self.calls), 2)
        self.assertEqual([f["messages"] for f in self.frames()], [2, 0])
        counters.changed(self.hub, [7])
        await self.idle()
        self.assertEqual((len(self.calls), len(self.frames())), (3, 2))  # те же числа — кадра нет

    async def test_an_event_during_the_request_still_waits_delay_after_itself(self):
        self.gate = threading.Event()
        with patch.object(counters, "DELAY", 0.2):
            await self.hub.join(7, 1)  # первая вкладка: запрос сразу
            await self.until(lambda: len(self.calls) == 1)  # запрос первой вкладки в пути: его держат ворота
            at = time.monotonic()
            counters.changed(self.hub, [7])  # вкладка на экране: соцсеть ещё принимает «здесь»
            self.gate.set()  # первый ответ — задолго до DELAY
            await self.idle()  # второй запрос — через DELAY после события: ждём, пока всё поставленное сработает
        self.assertEqual(len(self.calls), 2)
        self.assertGreater(self.times[1] - at, 0.15)  # не сразу после первого ответа (часы Windows — шаг ~16 мс)

    async def test_no_more_than_parallel_requests_at_once(self):
        for uid in range(1, 7):
            self.hub.tab(uid, uid)
        self.gate, limit = threading.Event(), Limit(counters.PARALLEL)
        with patch.object(counters, "_limit", limit):
            counters.catch_up(self.hub)
            # все шесть у предела, четыре — в get за воротами: поздние потоки иначе скрыли бы отсутствие предела
            await self.until(lambda: limit.entered == 6 and len(self.calls) == 4,
                             why=lambda: f"{limit.entered} of 6 at the limit")
            self.assertEqual((len(self.calls), self.most[0]), (4, 4))  # пятый и шестой ждут места
            self.gate.set()
            await self.idle()
        self.assertEqual((len(self.calls), self.most[0]), (6, 4))

    async def test_a_taken_timer_is_cancelled(self):
        self.hub.tab(7, 1)
        counters.changed(self.hub, [7])
        timer = counters._timers[7]
        counters.catch_up(self.hub)  # запрос сразу: отложенный снят — и отменён, а не брошен
        self.assertTrue(timer.cancelled())
        await self.idle()
        self.assertEqual(len(self.calls), 1)

    async def test_the_window_holds_requests_and_they_catch_up_when_it_closes(self):
        self.hub.tab(7, 1)
        as_health._down_until[0] = float("inf")
        counters.changed(self.hub, [7])
        await self.until(lambda: self.timers.slept.count(counters.RETRY) >= 3,  # догон дважды посмотрел на окно
                         why=lambda: f"the retry slept {self.timers.slept.count(counters.RETRY)} of 3 times")
        self.assertEqual(self.calls, [])
        self.assertIn(7, counters._pending)  # событие не потеряно
        as_health._down_until[0] = 0.0
        await self.idle()
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(self.frames(1)), 1)

    async def test_a_failure_keeps_the_person_marked_and_the_retry_brings_the_numbers(self):
        self.hub.tab(7, 1)
        self.answers = [RuntimeError("database is down")]  # например, база в access_token: не Gone и не Unavailable
        with self.assertLogs("asoplay.realtime", "WARNING"):
            counters.changed(self.hub, [7])
            await self.until(lambda: self.frames(1))  # догон — по признаку: под нагрузкой он позже 0,1 с
            await self.idle()
        self.assertEqual(len(self.calls), 2)  # сбой, потом догон
        self.assertEqual(self.frames(1)[-1]["notifications"], 5)

    async def test_a_failure_past_the_request_keeps_the_person_marked_too(self):
        self.hub.tab(7, 1)
        answers = [RuntimeError("broken round"), ({"messages": 1, "notifications": 0, "friend_requests": 0}, [], [])]
        with patch.object(session_counters, "fetch", side_effect=answers), self.assertLogs("asoplay.realtime", "ERROR"):
            counters.changed(self.hub, [7])
            await self.until(lambda: self.frames(1))
            await self.idle()
        self.assertEqual(self.frames(1), [{"type": "counters", "messages": 1, "notifications": 0, "friend_requests": 0}])

    async def test_a_failing_method_is_asked_after_a_growing_wait_and_events_do_not_hurry_it(self):
        self.hub.tab(7, 1)
        down = session_me.Unavailable(0, "500 server_error")
        self.answers = [down, down]
        # отступ сам не выйдет (BACKOFF 60): «срок вышел» — по слову проверки (expire), рост — по записанным срокам
        with self.assertLogs("asoplay.realtime", "WARNING") as logs, patch.object(session_counters, "BACKOFF", 60.0), \
                patch.object(session_counters, "BACKOFF_MAX", 240.0):
            counters.changed(self.hub, [7])
            await self.until(lambda: self.calls)  # запрос через DELAY ушёл: его _kick сработал
            waiting = await self.idle(pending_ok=counters._kick)  # сбой: ждёт ровно запрос через отступ
            self.assertEqual((len(self.calls), [call.delay for call in waiting]), (1, [60.0]))
            self.expire(waiting[0])  # срок вышел — ещё сбой: отступ вдвое
            waiting = await self.idle(pending_ok=counters._kick)
            self.assertEqual((len(self.calls), [call.delay for call in waiting]), (2, [120.0]))
            for _ in range(5):
                counters.changed(self.hub, [7])  # события в отступе — только отметка, запрос не раньше срока
                await asyncio.sleep(0)
            counters.catch_up(self.hub)  # и догон после снимка, и новая вкладка без памяти — тоже не раньше срока
            await self.hub.join(7, 2)
            waiting = await self.idle(pending_ok=counters._kick)
            self.assertEqual((len(self.calls), len(waiting)), (2, 1))  # запросов не прибавилось, ждёт один
            self.expire(waiting[0])
            await self.idle()  # ответ — и лишнего запроса нет: всё, что модуль поставил, сработало или снято
        self.assertEqual(len(self.calls), 3)  # сбой, сбой, ответ — пять событий запросов не добавили
        self.assertEqual(len(logs.records), 1)  # первая строка серии
        self.assertEqual((session_counters._failing, self.frames(1)[-1]["notifications"]), ({}, 5))  # ответ — сброс

    async def test_when_everyone_has_left_nothing_is_kept(self):
        self.answers = [N2, session_me.Refused(403), session_me.Unavailable(0, "500 server_error")]
        # REASK 60 сам не выйдет: отказ сессии 8 и её переспрос к close на месте — forget обязан снять и то, и другое
        with self.assertLogs("asoplay.realtime", "WARNING"), patch.object(session_counters, "REASK", 60.0):
            await self.hub.join(7, 1), await self.hub.join(8, 2), await self.hub.join(9, 3)
            self.assertEqual(len(await self.idle(pending_ok=counters._ask)), 1)  # ждёт ровно переспрос 8
            counters.changed(self.hub, [7, 8, 9])  # до close — ни шага цикла: его таймеры ещё ждут
            waiting = [c for c in self.timers.calls if not c.fired and not c.handle.cancelled()]
            for cid in (1, 2, 3):
                self.hub.close(cid)
            self.assertTrue(waiting)  # было что снимать: иначе «все сняты» прошло бы пусто
            self.assertEqual([c.cb.__name__ for c in waiting if not c.handle.cancelled()], [])  # снят каждый
            await self.idle()
        kept = (counters._memory, counters._pending, counters._running, counters._epoch, counters._timers, counters._reask,
                counters._due, session_counters._refused, session_counters._failing, counters._retrying[0])
        self.assertEqual(kept, ({}, set(), set(), {}, {}, {}, {}, {}, {}, False))

    async def test_a_paused_session_is_skipped_for_another_live_one(self):
        self.hub.tab(7, 1, session="paused"), self.hub.tab(7, 2, session="ok")
        session_me._paused["paused"] = float("inf")
        counters.changed(self.hub, [7])
        await self.idle()
        self.assertEqual([call[0] for call in self.calls], ["ok"])

    async def test_a_reconnect_catches_up_everyone_with_tabs(self):
        for uid, cid in ((7, 1), (8, 2), (9, 3)):
            self.hub.tab(uid, cid)
        counters.catch_up(self.hub)
        await self.idle()
        self.assertEqual(sorted(call[0] for call in self.calls), ["s7", "s8", "s9"])
        self.assertEqual(sorted(cid for cid, _ in self.hub.sent), [1, 2, 3])

    async def test_a_dead_session_is_closed_the_usual_way(self):
        self.hub.tab(7, 1)
        self.answers = [session_me.Gone()]
        touched = []

        def touch(session, ip, agent):  # как в жизни: /me ответил «сессии нет» — она закрыта, её вкладки тоже
            touched.append(("touch", session))
            self.hub.close(1)
        with patch.object(session_people, "forget", side_effect=touched.append), \
                patch.object(sessions, "touch_session", side_effect=touch):
            counters.changed(self.hub, [7])
            await self.idle()
        self.assertEqual(touched[:2], ["s7", ("touch", "s7")])  # /me заново — touch_session закроет сессию
        self.assertEqual(self.frames(), [])

    async def test_without_login_through_the_social_network_nothing_is_asked(self):
        self.hub.tab(7, 1)
        with patch.object(as_sessions, "enabled", return_value=False):
            counters.changed(self.hub, [7])
            counters.catch_up(self.hub)
            await self.hub.join(8, 2)
            await self.idle()
        self.assertEqual((self.calls, self.hub.sent, counters._pending), ([], [], set()))


if __name__ == "__main__":
    unittest.main()
