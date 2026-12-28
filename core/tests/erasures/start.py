"""
Запуск и остановка расписания стирания: до startup() и после shutdown() поводы ничего не делают, startup()
снимает стоп прошлой остановки и ставит суточный слот через daily_slots, сервер поднимает расписание раньше
realtime.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import inspect
import unittest
from unittest.mock import patch

from core.classes import as_api
from core.functions import daily_slots, erasure_schedule as schedule, erasures
from core.tests.erasures.lib import NOW


class Gate(unittest.TestCase):
    def setUp(self):
        self.addCleanup(erasures._stop.clear)

    def test_before_startup_and_after_shutdown_an_occasion_does_nothing(self):
        with (patch.object(schedule, "_drain") as drain, patch.object(erasures, "run_pass") as run,
              patch.object(as_api, "configured", return_value=False)):
            schedule.soon()  # сервер не запущен: проверки, которые шлют хабу snapshot_ok, прохода не откроют
            asyncio.run(self.cycle())
            schedule.soon()
            locked = schedule._running.locked()  # пропусти soon() повод — замок взят, и подделка его не отдаст
        if locked:
            schedule._running.release()
        self.assertFalse(locked)
        drain.assert_not_called()
        run.assert_not_called()

    async def cycle(self):
        erasures._stop.set()  # прошлая остановка сервера
        await schedule.startup()
        self.assertEqual((schedule._started.is_set(), erasures._stop.is_set()), (True, False))
        await schedule.shutdown()
        self.assertEqual((schedule._started.is_set(), erasures._stop.is_set()), (False, True))  # идущий встанет

    def test_startup_runs_the_daily_slot_through_daily_slots(self):
        seen = {}

        async def fake_run(what, log, attempt, last_slot, seconds_to_next, clock):
            seen.update(what=what, slots=(last_slot, seconds_to_next), clock=clock, result=await attempt(NOW))

        async def cycle():
            await schedule.startup()
            for _ in range(500):
                if "result" in seen:
                    break
                await asyncio.sleep(0.01)
            await schedule.shutdown()
        with (patch.object(daily_slots, "run", fake_run),
              patch.object(schedule, "run_daily", return_value="ran") as daily):
            asyncio.run(cycle())
        daily.assert_called_once_with(NOW)
        self.assertEqual(seen, {"what": "Erasures", "slots": (schedule.last_slot, schedule.seconds_to_next),
                                "clock": schedule.utc_now, "result": "ran"})

    def test_the_server_starts_the_schedule_before_realtime(self):
        from core import lifecycle  # первое подключение к соцсети (snapshot_ok) — уже повод: флаг поднят до него
        source = inspect.getsource(lifecycle._start_link_and_tasks)
        self.assertLess(source.index("erasure_schedule.startup()"), source.index("realtime.hub.social.start()"))
