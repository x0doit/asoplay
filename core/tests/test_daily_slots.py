"""
Суточные проходы по расписанию (core/functions/daily_slots.py run — уборка хранилища картинок и правило 30 дней):
решение и сон — от одного «сейчас», такт не реже TICK. Ранний подъём (сон по монотонным часам, решение по настенным)
не съедает сутки; поздний (машина стояла) запускает проход сразу. Слот закрывают проход и ответ «за слот уже был»
(None); занятый замок (BUSY) — повтор на следующем такте и не сбой; сбой — повтор, но GIVE_UP сбоев подряд за слот
закрывают его до следующего, в новом слоте счёт заново. Обёртки зовут цикл со своим проходом и слотом. Без базы:
проход подменён, часы свои — сон сдвигает их, а сам проход занимает 50 мс.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import logging
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from core.functions import daily_slots, image_cleanup, image_upkeep, lists_sweep
from core.functions.daily_slots import BUSY

EARLY = timedelta(milliseconds=1)  # долгий сон кончается на миллисекунду раньше по настенным часам
WORK = timedelta(milliseconds=50)  # сам проход — запросы в базу
log = logging.getLogger("asoplay.test_daily_slots")


class Harness:
    """Часы, сон и проход для цикла: answers — ответы прохода по очереди (исключение — сбой), когда кончились —
    «прошёл»; stop — когда часы его перешли, цикл кончается."""

    def __init__(self, start, answers, stop, jump=None):
        self.now, self.answers, self.stop, self.jump = start, list(answers), stop, jump
        self.runs, self.sleeps = [], []

    def clock(self):
        return self.now

    async def sleep(self, seconds):
        self.sleeps.append(seconds)
        if self.jump is not None:  # машина стояла: проснулись сильно позже
            self.now, self.jump = self.jump, None
        else:
            self.now += timedelta(seconds=seconds) - (EARLY if seconds > 1 else timedelta(0))
        if self.now > self.stop:
            raise asyncio.CancelledError

    def run_once(self, now=None, **kw):
        self.runs.append(now)
        self.now += WORK
        answer = self.answers.pop(0) if self.answers else {"expired": 0}
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def attempt(self, now):
        return self.run_once(now)


class Loop(unittest.IsolatedAsyncioTestCase):
    """Сам цикл со слотом уборки (00:30 UTC)."""

    async def loop(self, harness):
        with self.assertRaises(asyncio.CancelledError):
            await daily_slots.run("A test pass", log, harness.attempt, image_cleanup.last_slot,
                                  image_cleanup.seconds_to_next, clock=harness.clock, sleep=harness.sleep)
        return harness

    async def test_an_early_wake_no_longer_eats_the_day(self):
        h = await self.loop(Harness(datetime(2026, 11, 22, 14, 45, 2), [], stop=datetime(2026, 11, 23, 0, 40)))
        self.assertEqual(len(h.runs), 2)  # при старте и в эту же ночь, а не через сутки
        self.assertGreaterEqual(h.runs[1], datetime(2026, 11, 23, 0, 30))
        self.assertLess(h.runs[1], datetime(2026, 11, 23, 0, 30, 1))
        self.assertLessEqual(max(h.sleeps), daily_slots.TICK)

    async def test_a_late_wake_after_a_pause_runs_at_once(self):
        h = await self.loop(Harness(datetime(2026, 11, 22, 23, 50), [], stop=datetime(2026, 11, 23, 3, 1),
                                    jump=datetime(2026, 11, 23, 3, 0)))
        self.assertEqual([run.replace(microsecond=0) for run in h.runs],
                         [datetime(2026, 11, 22, 23, 50), datetime(2026, 11, 23, 3, 0)])

    async def test_busy_and_a_failure_are_retried_and_already_done_closes_the_slot(self):
        with self.assertLogs(log, "ERROR"):
            h = await self.loop(Harness(datetime(2026, 11, 23, 9, 0), [BUSY, RuntimeError("db down"), None],
                                        stop=datetime(2026, 11, 23, 10, 30)))
        self.assertEqual(len(h.runs), 3)  # занят, сбой, «уже был» — и до конца слота ни одного прохода, хотя тактов 9
        self.assertEqual(h.answers, [])
        self.assertEqual(h.sleeps[:3], [daily_slots.TICK] * 3)

    async def test_three_failures_in_a_row_give_up_until_the_next_slot_and_busy_is_not_one(self):
        answers = [RuntimeError("folder"), BUSY, RuntimeError("folder"), RuntimeError("folder")]
        with self.assertLogs(log, "WARNING") as logs:
            h = await self.loop(Harness(datetime(2026, 11, 23, 9, 0), answers, stop=datetime(2026, 11, 24, 0, 45)))
        self.assertEqual(len(h.runs), 5)  # сбой, занят, сбой, сбой — до 00:30 ни одного, потом новый слот
        self.assertGreaterEqual(h.runs[4], datetime(2026, 11, 24, 0, 30))
        self.assertLess(h.runs[4], datetime(2026, 11, 24, 0, 30, 1))
        gave_up = [r.getMessage() for r in logs.records if r.levelno == logging.WARNING]
        self.assertEqual(len(gave_up), 1)
        self.assertIn("gives up until the next slot", gave_up[0])

    async def test_a_new_slot_counts_failures_afresh(self):
        fail = [RuntimeError("db down")] * 4
        with self.assertLogs(log, "WARNING"):
            h = await self.loop(Harness(datetime(2026, 11, 23, 0, 0), fail, stop=datetime(2026, 11, 23, 1, 0)))
        self.assertEqual(len(h.runs), 5)  # три сбоя за вчерашний слот, в 00:30 — сбой и повтор, а не отказ сразу


class Wrappers(unittest.IsolatedAsyncioTestCase):
    """Обёртки: уборка — со своим слотом и вставкой показов перед проходом, правило 30 дней — со своим временем."""

    async def test_the_cleanup_wakes_early_and_still_runs_that_night_after_the_shows(self):
        h, flushed = Harness(datetime(2026, 11, 22, 14, 45, 2), [], stop=datetime(2026, 11, 23, 0, 40)), []

        async def flush():
            flushed.append(h.now)
        with patch.object(image_cleanup, "utc_now", h.clock), patch.object(image_cleanup, "run_once", h.run_once), \
                patch.object(image_upkeep, "flush", flush), patch.object(daily_slots.asyncio, "sleep", h.sleep), \
                self.assertRaises(asyncio.CancelledError):
            await image_cleanup.daily()
        self.assertEqual(len(h.runs), 2)
        self.assertEqual(flushed, h.runs)  # показы — до каждой уборки, тем же «сейчас»

    async def test_the_lists_sweep_wakes_early_and_still_runs_that_night(self):
        h = Harness(datetime(2026, 11, 22, 12, 22, 28), [0], stop=datetime(2026, 11, 23, 4, 10))
        with patch.object(lists_sweep, "utc_now", h.clock), patch.object(lists_sweep, "run_once", h.run_once), \
                self.assertRaises(asyncio.CancelledError):
            await lists_sweep._loop((4, 0), sleep=h.sleep)
        self.assertEqual(len(h.runs), 2)
        self.assertGreaterEqual(h.runs[1], datetime(2026, 11, 23, 4, 0))
        self.assertLess(h.runs[1], datetime(2026, 11, 23, 4, 0, 1))


if __name__ == "__main__":
    unittest.main()
