"""
Сторож сборки мусора (core/classes/gc_watch.py): сборка поколения 2 дольше 100 мс — одна строка WARNING с длительностью,
собранным, неуборными и выделенными блоками; короче — тишина; поколения 0 и 1 не мерятся; сторож ставится один раз, и
core/worker.py ставит его до uvicorn.Config. Часы — gc_watch._clock, сборки — прямыми вызовами обратного вызова.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import gc
import inspect
import unittest
from unittest.mock import patch

from core import worker
from core.classes import gc_watch


class GcWatch(unittest.TestCase):
    def setUp(self):
        self.now = [10.0]
        clock = patch.object(gc_watch, "_clock", lambda: self.now[0])
        clock.start()
        self.addCleanup(clock.stop)
        gc_watch._started.clear()

    def collect(self, generation, seconds, collected=7, uncollectable=0):
        """Одна сборка поколения generation длиной seconds — так, как её видит gc.callbacks."""
        gc_watch._on_gc("start", {"generation": generation})
        self.now[0] += seconds
        gc_watch._on_gc("stop", {"generation": generation, "collected": collected, "uncollectable": uncollectable})

    def test_a_long_full_collection_writes_one_warning_and_a_short_one_nothing(self):
        with self.assertLogs("asoplay.gc", "WARNING") as logs:
            self.collect(2, 0.150, collected=42, uncollectable=1)
            self.collect(2, 0.050)
            self.collect(1, 0.500)
            self.collect(0, 0.500)
        self.assertEqual(len(logs.records), 1, logs.output)
        message = logs.records[0].getMessage()
        self.assertRegex(message, r"^GC generation 2 took 150 ms: collected 42, uncollectable 1, allocated blocks \d+")

    def test_a_stop_without_a_start_is_ignored(self):
        with patch.object(gc_watch.log, "warning") as warning:
            gc_watch._on_gc("stop", {"generation": 2, "collected": 0, "uncollectable": 0})
        warning.assert_not_called()

    def test_it_is_installed_once_and_prepare_installs_it_before_uvicorn(self):
        before = list(gc.callbacks)
        self.addCleanup(lambda: gc.callbacks.__setitem__(slice(None), before))
        gc_watch.install()
        gc_watch.install()
        self.assertEqual(gc.callbacks.count(gc_watch._on_gc), 1)
        source = inspect.getsource(worker.prepare)
        self.assertLess(source.index("gc_watch.install()"), source.index("uvicorn.Config("))


if __name__ == "__main__":
    unittest.main()
