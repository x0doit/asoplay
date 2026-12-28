"""
Отправитель на поддельном соединении: пакет до 500 событий с id «b-…», удаление только после events_ok с тем же
id, busy — ждать ответа на прежний, server_error — тот же набор с новым id, нет ответа — повтор по тому же сокету,
обрыв — повтор после переподключения, client_forbidden — до нового соединения, validation_failed — стоп без удаления,
пробуждение из потока обработчика, темп пакетов.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import re
import threading
import time
import unittest
from unittest.mock import patch

from core.functions import as_events, as_events_sender
from core.tests.as_events.lib import FakeLink, Waiting, row


class SenderCase(unittest.IsolatedAsyncioTestCase):
    ROWS = 3    # сколько серий в очереди до старта отправителя
    PACE = 0.0
    ANSWER_WAIT = 0.3  # столько отправитель ждёт ответа на пакет, потом шлёт тот же набор с новым id

    async def asyncSetUp(self):
        for name, value in (("PACE", self.PACE), ("ANSWER_WAIT", self.ANSWER_WAIT), ("IDLE", 0.2)):
            p = patch.object(as_events_sender, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.waits = Waiting()  # sleep и wait_for отправителя по порядку — признаки вместо часов (З19.3)
        p = patch.object(as_events_sender, "asyncio", self.waits)
        p.start()
        self.addCleanup(p.stop)
        self.queue = [row(n, episode=n) for n in range(1, self.ROWS + 1)]
        self.link = FakeLink()
        self.sender = as_events_sender.Sender(self.link, take=self.take, drop=self.drop)
        self.sender.start()

    async def asyncTearDown(self):
        await self.sender.stop()

    def take(self):
        return list(self.queue[:as_events.BATCH])

    def drop(self, rows):
        ids = {r.id for r in rows}
        before = len(self.queue)
        self.queue = [r for r in self.queue if r.id not in ids]
        return before - len(self.queue)

    async def until(self, sign, why, limit=30.0):  # предел — сторож провала (З19): на зелёном прогоне не ждёт
        """Ждать признак sign() не дольше limit секунд: под нагрузкой потоки и шаги приходят позже часов проверки."""
        deadline = time.monotonic() + limit
        while not sign():
            if time.monotonic() > deadline:
                self.fail(f"no sign in {limit} s: {why()}")
            await asyncio.sleep(0.01)

    async def frames(self, n, wait=30.0):
        """Ждать, пока уйдёт n кадров; предел wait — сторож провала (З19), на зелёном прогоне не ждёт."""
        deadline = time.monotonic() + wait
        while len(self.link.sent) < n and time.monotonic() < deadline:
            await asyncio.sleep(0.01)
        self.assertGreaterEqual(len(self.link.sent), n, self.link.sent)
        return self.link.sent[n - 1]

    def ok(self, frame):
        self.link.answer({"type": "events_ok", "id": frame["id"], "accepted": len(frame["events"]),
                          "duplicates": 0, "ignored": 0})

    def error(self, frame, code, retry_after=None):
        answer = {"type": "events_error", "id": frame["id"] if frame else None, "code": code}
        if retry_after is not None:
            answer["retry_after"] = retry_after
        self.link.answer(answer)


class Batches(SenderCase):
    async def test_events_ok_removes_exactly_that_batch(self):
        frame = await self.frames(1)
        self.assertEqual(frame["type"], "events")
        self.assertRegex(frame["id"], r"^b-1-\d+$")
        self.assertTrue(re.fullmatch(r"[A-Za-z0-9_.:-]{1,64}", frame["id"]))
        self.assertEqual(frame["events"], [as_events.frame(r) for r in self.take()])
        self.ok(frame)
        await asyncio.sleep(0.1)
        self.assertEqual(self.queue, [])
        self.assertEqual(len(self.link.sent), 1)

class BigQueue(SenderCase):
    ROWS = 501
    PACE = 0.3
    ANSWER_WAIT = 60.0  # дольше сторожа frames (30 с): второй пакет придёт только от ответа, а не по сроку (З19)

    async def test_a_batch_has_at_most_500_events_and_the_next_goes_after_the_answer_at_its_pace(self):
        first = await self.frames(1)
        self.assertEqual(len(first["events"]), 500)
        # отправитель ждёт ответа на этот пакет (срок — ANSWER_WAIT) и второго не шлёт: в полёте один пакет
        waits = lambda: [limit for kind, limit in self.waits.log if kind == "wait_for"]  # noqa: E731
        await self.until(lambda: any(limit > self.ANSWER_WAIT - 1 for limit in waits()), lambda: f"waits {waits()}")
        self.assertEqual(len(self.link.sent), 1)
        answered = time.monotonic()
        self.ok(first)
        second = await self.frames(2)
        self.assertEqual([e["episode"] for e in second["events"]], [501])
        # PACE — от отправки первого, по меткам соединения, а не по sleep проверки: под нагрузкой он длиннее (З19)
        self.assertGreaterEqual(self.link.sent_at[1] - self.link.sent_at[0], self.PACE - 0.02)  # шаг часов Windows
        self.assertGreaterEqual(self.link.sent_at[1], answered)  # и не раньше ответа


class FullLink(SenderCase):
    PACE = 0.1

    async def test_a_link_that_takes_no_frame_does_not_make_the_queue_spin(self):
        log = self.waits.log
        self.sender._take = lambda: log.append(("take",)) or self.take()
        self.link.send = lambda frame: False  # соединение готово, но его очередь полна
        await self.until(lambda: log.count(("take",)) >= 4, lambda: f"{log.count(('take',))} reads")
        reads = [i for i, entry in enumerate(log) if entry == ("take",)]
        for a, b in zip(reads, reads[1:4]):  # не чаще раза в PACE: перед следующим чтением — пауза после отказа
            self.assertIn(("sleep", self.PACE), log[a:b], log[a:b])
        self.assertEqual(len(self.queue), 3)  # ничего не удалено


class Answers(SenderCase):
    async def test_server_error_sends_the_same_events_again_with_a_new_id_after_retry_after(self):
        first = await self.frames(1)
        self.error(first, "server_error", retry_after=0.2)
        second = await self.frames(2)
        self.assertNotEqual(second["id"], first["id"])
        self.assertEqual(second["events"], first["events"])
        self.assertEqual(len(self.queue), 3)  # без events_ok ничего не удалено

    async def test_busy_waits_for_the_answer_to_the_previous_batch(self):
        first = await self.frames(1)                  # ответа нет — повтор с новым id
        second = await self.frames(2)
        self.error(second, "busy", retry_after=1)
        await asyncio.sleep(0.1)
        self.assertEqual(len(self.link.sent), 2)      # ждёт ответа на первый, не шлёт
        self.ok(first)
        await asyncio.sleep(0.2)
        self.assertEqual(self.queue, [])
        self.assertEqual(len(self.link.sent), 2)

    async def test_no_answer_on_a_live_connection_sends_again_on_the_same_socket(self):
        first = await self.frames(1)
        second = await self.frames(2)
        self.assertEqual((self.link.ready, self.link.generation), (True, 1))  # соединение не рвали
        self.assertEqual(second["events"], first["events"])
        self.ok(first)                                 # поздний ответ на первый тоже засчитывается
        await asyncio.sleep(0.1)
        self.assertEqual(self.queue, [])

    async def test_a_break_sends_the_same_events_after_reconnecting(self):
        first = await self.frames(1)
        self.link.ready = False
        mark = len(self.waits.log)
        self.link.answer({"type": "closed", "generation": 1})
        # два отдыха после обрыва: шаг дважды увидел, что соединения нет, — и ни разу не пробовал слать
        rests = lambda: self.waits.log[mark:].count(("wait_for", as_events_sender.IDLE))  # noqa: E731
        await self.until(lambda: rests() >= 2, lambda: f"{rests()} rests after the break")
        self.assertEqual((len(self.link.sent), self.link.refused), (1, []))  # без соединения не шлёт и не пробует
        self.link.generation, self.link.ready = 2, True
        self.link.answer({"type": "ready", "generation": 2})
        second = await self.frames(2)
        self.assertEqual(second["events"], first["events"])

    async def test_client_forbidden_waits_for_a_new_connection(self):
        first = await self.frames(1)
        mark = len(self.waits.log)
        self.error(first, "client_forbidden")
        # два отдыха после ответа: первый прошёл целиком, и шаг заново посмотрел запрет — он не забыт
        rests = lambda: self.waits.log[mark:].count(("wait_for", as_events_sender.IDLE))  # noqa: E731
        await self.until(lambda: rests() >= 2, lambda: f"{rests()} rests after client_forbidden")
        self.assertEqual(len(self.link.sent), 1)
        self.link.reconnect()
        await self.frames(2)
        self.assertEqual(len(self.queue), 3)

    async def test_validation_failed_keeps_the_events_and_stops_sending(self):
        await self.frames(1)
        with self.assertLogs("asoplay.as_events", "CRITICAL"):
            self.error(None, "validation_failed")
            await self.until(self.sender._task.done, lambda: "the stopped sender's loop still runs")
        self.assertTrue(self.sender.stopped)
        self.link.reconnect()  # цикл отправителя кончился: слать после переподключения некому
        self.assertEqual((len(self.link.sent), len(self.queue)), (1, 3))


class Waking(SenderCase):
    async def test_a_new_event_from_a_request_thread_goes_at_once(self):
        first = await self.frames(1)
        self.ok(first)
        with patch.object(as_events_sender, "IDLE", 30.0):
            # отправитель ждёт со сроком 30 с: новый кадр за секунду придёт только от пробуждения, а не от его чтения
            await self.until(lambda: ("wait_for", 30.0) in self.waits.log, lambda: "the sender never rested 30 s")
            self.queue.append(row(9, "rating", score=8))
            threading.Thread(target=as_events.wake).start()
            frame = await self.frames(2, wait=1.0)
        self.assertEqual(frame["events"][0]["score"], 8)


class NoLink(SenderCase):
    ROWS = 0  # очередь пуста: отправитель не ждёт ответа на пакет, и каждое пробуждение в окне — через ветку без связи

    async def test_waking_without_a_link_does_not_spin_and_lets_the_loop_run(self):
        # Обрыв 02.11 на проде: сохранение прогресса будило отправителя, пока соединения не было, — ожидание
        # возвращалось сразу, цикл событий вставал (ни /health, ни переподключения), память росла до OOM
        takes, beats, rests, steps = [], [], [], []
        self.sender._take = lambda: takes.append(1) or self.take()
        self.link.ready = False
        rest, step = self.sender._rest, self.sender._step

        async def counted_rest():  # заходы в ожидание: без холостого круга — около одного на пробуждение
            rests.append(1)
            await rest()

        async def counted_step():  # шаги отправителя: холостой круг — тысячи, даже если он уступает ход
            steps.append(1)
            await step()
        self.sender._rest, self.sender._step = counted_rest, counted_step
        wakes, windows = 5, []

        async def heartbeat():
            while True:
                beats.append(time.monotonic())
                await asyncio.sleep(0.01)
        start = time.monotonic()
        task = asyncio.create_task(heartbeat())
        try:
            with patch.object(as_events_sender, "IDLE", 30.0):  # отдых кончается только от пробуждения
                await self.until(lambda: ("wait_for", 30.0) in self.waits.log, lambda: "the sender never rested 30 s")
                for _ in range(wakes):
                    taken, ticked = len(rests), len(beats)
                    threading.Thread(target=as_events.wake).start()
                    # признаки, а не окно в 0,05 с: это пробуждение взято (отдых кончился им) и цикл жив (тик соседа)
                    await self.until(lambda: len(rests) > taken and len(beats) > ticked,
                                     lambda: f"rests {len(rests)}, beats {len(beats)}")
                    windows.append(len(beats))
        finally:
            task.cancel()
        edges = [start, *beats, time.monotonic()]
        # Признаки, а не часы (под нагрузкой паузы цикла обычны, З19): цикл жив — соседняя задача шла в каждом окне,
        # не стоит — нет паузы дольше секунды; не крутится — на пробуждение до двух шагов и заходов в ожидание
        self.assertTrue(all(b > a for a, b in zip([0, *windows], windows)), windows)
        self.assertLess(max(b - a for a, b in zip(edges, edges[1:])), 1.0)
        self.assertEqual(takes, [])         # без соединения очередь не читается
        self.assertLessEqual(len(rests), 2 * wakes, len(rests))
        self.assertLessEqual(len(steps), 2 * wakes, len(steps))
