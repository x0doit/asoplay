"""
Поводы для прохода по курсору: проход в процессе один, повод во время любого (и суточного) — ещё один после
него, и тот, что пришёл, пока замок освобождается; проход в другом процессе — повтор через RETRY; сбой — в
журнал, поток не поднялся — замок свободен.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import threading
from unittest.mock import patch

from core.classes import as_api
from core.functions import daily_slots, erasure_schedule as schedule, erasures
from core.tests.as_events.lib import FakeConn
from core.tests.erasures.lib import DONE, NOW, Started, wait_until
from core.tests.thread_waits import HOLD, WAIT, joined


class Threads:
    """threading для erasure_schedule: каждый Thread записан в made, остальное — настоящий threading. Пишется только
    Thread: Timer у модуля — лишь в ветке BUSY (повтор через RETRY), в проверке ниже его нет."""

    def __init__(self):
        self.made = []

    def __getattr__(self, name):
        return getattr(threading, name)

    def Thread(self, *args, **kwargs):
        thread = threading.Thread(*args, **kwargs)
        self.made.append(thread)
        return thread


class Occasions(Started):
    def slow(self, holds):
        """Подделка прохода: holds(full) — этот ждёт release; проходы — в self.passes."""
        self.started, self.release, self.passes = threading.Event(), threading.Event(), []

        def run_pass(full=False):
            self.passes.append(full)
            if holds(full):
                self.started.set()
                self.release.wait(HOLD)
            return DONE
        return patch.object(erasures, "run_pass", side_effect=run_pass)

    def test_one_pass_at_a_time_and_occasions_during_it_bring_one_more(self):
        threads = Threads()
        with self.slow(lambda full: not self.passes[1:]), patch.object(schedule, "threading", threads):
            schedule.soon()
            self.assertTrue(self.started.wait(WAIT))
            schedule.soon()  # проход идёт — повод не теряется и не множится
            schedule.soon()
            self.release.set()
            wait_until(lambda: len(self.passes) == 2 and not schedule._running.locked())
            # признак, а не часы: каждый поднятый поток прохода запущен и кончился, замок свободен — третьему неоткуда
            wait_until(lambda: all(thread.ident is not None and not thread.is_alive() for thread in threads.made)
                       and not schedule._running.locked())
        self.assertEqual(self.passes, [False, False])

    def test_an_occasion_during_the_daily_pass_brings_a_cursor_pass_after_it(self):
        with (self.slow(lambda full: full), patch.object(schedule, "connect", return_value=FakeConn()),
              patch.object(as_api, "configured", return_value=True)):
            daily = threading.Thread(target=schedule.run_daily, args=(NOW,))
            daily.start()
            self.assertTrue(self.started.wait(WAIT))
            schedule.soon()  # суточный держит замок: повод ждёт его, а не идёт рядом
            self.assertEqual(self.passes, [True])
            self.release.set()
            joined(self, [daily])
            wait_until(lambda: len(self.passes) == 2 and not schedule._running.locked())
        self.assertEqual(self.passes, [True, False])

    def test_a_pass_in_another_process_is_tried_again_later(self):
        timers = []

        class Timer:
            def __init__(self, delay, fn):
                timers.append((delay, fn))
                self.daemon = False

            def start(self):
                pass
        with (patch.object(erasures, "run_pass", return_value=daily_slots.BUSY),
              patch.object(schedule.threading, "Timer", Timer)):
            schedule.soon()
            wait_until(lambda: timers and not schedule._running.locked())
        self.assertEqual(timers, [(schedule.RETRY, schedule.soon)])

    def test_a_failed_pass_is_logged_and_frees_the_lock(self):
        with (patch.object(erasures, "run_pass", side_effect=RuntimeError("db down")),
              self.assertLogs("asoplay.erasures", "ERROR") as logs):
            schedule.soon()
            wait_until(lambda: not schedule._running.locked())
        self.assertIn("Erasure pass failed", logs.output[0])

    def test_a_thread_that_does_not_start_frees_the_lock(self):
        with (patch.object(threading.Thread, "start", side_effect=RuntimeError("can't start new thread")),
              self.assertLogs("asoplay.erasures", "ERROR") as logs):
            schedule.soon()  # не бросает: догон чисел колокольчика после повода тоже дойдёт
        self.assertFalse(schedule._running.locked())
        self.assertIn("Could not start an erasure pass", logs.output[0])

    def test_an_occasion_while_the_lock_is_being_freed_is_not_lost(self):
        real, passes = schedule._running, []

        class Freeing:
            """Замок прохода, у которого повод приходит ровно между последней проверкой _again и освобождением."""
            first = True

            def acquire(self, blocking=True):
                return real.acquire(blocking)

            def locked(self):
                return real.locked()

            def release(self):
                if Freeing.first:
                    Freeing.first = False
                    schedule.soon()  # замок ещё взят: повод — в _again
                real.release()
        with (patch.object(schedule, "_running", Freeing()),
              patch.object(erasures, "run_pass", side_effect=lambda: passes.append(1) or DONE)):
            schedule.soon()
            wait_until(lambda: len(passes) == 2 and not real.locked())
        self.assertEqual(len(passes), 2)
