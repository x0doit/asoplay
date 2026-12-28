"""
Суточный проход стирания: полный, отметка только за дошедший до конца, ждёт идущий проход, раз за слот, без
соцсети — молча; слот — 04:30 UTC.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
from datetime import datetime
from unittest.mock import patch

from core.classes import as_api
from core.functions import daily_slots, erasure_schedule as schedule, erasures
from core.tests.as_events.lib import FakeConn
from core.tests.erasures.lib import DONE, NOW, Started


class Daily(Started):
    def setUp(self):
        super().setUp()
        self.conn = FakeConn()
        self.enterContext(patch.object(schedule, "connect", return_value=self.conn))
        self.enterContext(patch.object(schedule, "utc_now", return_value=NOW))
        self.enterContext(patch.object(as_api, "configured", return_value=True))

    def test_the_daily_pass_is_full_and_marked_only_when_complete(self):
        with patch.object(erasures, "run_pass", return_value={**DONE, "people": 3}) as run:
            self.assertEqual(schedule.run_daily(NOW)["people"], 3)
        run.assert_called_once_with(full=True)
        self.assertEqual(self.conn.statements("INSERT INTO aviev_task_runs")[0][1], ("erasures", NOW, NOW, 3))
        self.conn.sql.clear()
        for answer in ({**DONE, "complete": False}, daily_slots.BUSY):
            with patch.object(erasures, "run_pass", return_value=answer):
                self.assertEqual(schedule.run_daily(NOW), daily_slots.BUSY)  # повтор на следующем такте
        self.assertFalse(self.conn.statements("INSERT INTO aviev_task_runs"))

    def test_the_daily_pass_waits_for_a_running_one_and_runs_once_a_slot(self):
        with patch.object(erasures, "run_pass") as run:
            with schedule._running:  # идёт проход по курсору
                self.assertEqual(schedule.run_daily(NOW), daily_slots.BUSY)
            self.conn.answer = lambda sql, params: ([(NOW, NOW)], 1)  # за этот слот уже был
            self.assertIsNone(schedule.run_daily(NOW))
        run.assert_not_called()

    def test_without_the_social_network_the_daily_slot_closes_quietly(self):
        with patch.object(as_api, "configured", return_value=False), patch.object(erasures, "run_pass") as run:
            self.assertIsNone(schedule.run_daily(NOW))
        run.assert_not_called()
        self.assertEqual(self.conn.sql, [])

    def test_the_daily_slot_is_04_30_utc(self):
        self.assertEqual(schedule.last_slot(datetime(2026, 11, 24, 4, 29)), datetime(2026, 11, 23, 4, 30))
        self.assertEqual(schedule.last_slot(datetime(2026, 11, 24, 4, 30)), datetime(2026, 11, 24, 4, 30))
        self.assertEqual(schedule.seconds_to_next(datetime(2026, 11, 24, 4, 0)), 1800)
