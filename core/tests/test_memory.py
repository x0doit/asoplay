"""
Память процесса (core/classes/memory.py): вызовы glibc, их порядок и константы — один mallopt(M_ARENA_MAX=-8, 2)
(порогов mmap и возврата нет), потом в потоке malloc_trim(0) раз в EVERY=600 секунд на Event.wait и строка INFO на
каждый шестой возврат; отказ mallopt — одна строка WARNING, возврат идёт дальше; не Linux — тишина: glibc не грузится,
потока нет, строк нет; stop() гасит поток; libc — через ctypes.CDLL с типами; core/lifecycle.py зовёт start() первой
строкой startup(), до db.pool_on(), и stop() последней строкой shutdown(). glibc — подставная, шаги потока отмеряет
проверка тиками своего Event (core/tests/thread_waits.py: сроки WAIT и HOLD), без часов и сна.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import ast
import ctypes
import sys
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from core.classes import memory
from core.tests.thread_waits import HOLD, WAIT

ROOT = Path(__file__).resolve().parents[2]
START = [("mallopt", -8, 2)]


class FakeLibc:
    """glibc для проверок: вызовы по порядку; mallopt отвечает по очереди из answers."""

    def __init__(self, answers=(1,)):
        self.calls, self._answers = [], list(answers)

    def mallopt(self, option, value):
        self.calls.append(("mallopt", option, value))
        return self._answers.pop(0)

    def malloc_trim(self, pad):
        self.calls.append(("malloc_trim", pad))
        return 1


class Ticks:
    """Event потока под управлением проверки: wait(срок) пишет срок и ждёт тика (False — пора вернуть память) или
    set() (True — стоп)."""

    def __init__(self):
        self.waited, self._ticks, self._set = [], 0, False
        self._cond = threading.Condition()

    def wait(self, timeout=None):
        with self._cond:
            self.waited.append(timeout)
            self._cond.notify_all()
            if not self._cond.wait_for(lambda: self._ticks or self._set, HOLD) or self._set:
                return True
            self._ticks -= 1
            return False

    def set(self):
        with self._cond:
            self._set = True
            self._cond.notify_all()

    def tick(self, waits):
        """Один шаг потока; True — поток снова встал в wait, всего waits ожиданий: шаг закончен."""
        with self._cond:
            self._ticks += 1
            self._cond.notify_all()
            return self._cond.wait_for(lambda: len(self.waited) >= waits, WAIT)


class Threading:
    """threading для memory: Event() — тики проверки, остальное — настоящий threading."""

    def __init__(self, ticks):
        self._ticks = ticks

    def __getattr__(self, name):
        return getattr(threading, name)

    def Event(self):
        return self._ticks


class Memory(unittest.TestCase):
    def setUp(self):
        self.addCleanup(memory.stop)

    def test_calls_their_order_constants_and_the_line_on_every_sixth_trim(self):
        ticks, libc = Ticks(), FakeLibc()
        with patch.object(memory, "threading", Threading(ticks)), \
                patch.object(memory, "rss_anon", side_effect=[361, 290]), \
                self.assertLogs("asoplay.memory", "INFO") as logs:
            self.assertTrue(memory.start(libc))
            self.assertEqual(libc.calls, START)
            thread = memory._thread
            for turn in range(1, 7):
                self.assertTrue(ticks.tick(turn + 1), f"trim {turn} did not end")
            memory.stop()
        self.assertFalse(thread.is_alive())
        self.assertEqual(libc.calls, START + [("malloc_trim", 0)] * 6)
        self.assertEqual(ticks.waited, [600.0] * 7)
        lines = [record.getMessage() for record in logs.records]
        self.assertEqual(len(lines), 2, lines)
        self.assertEqual(lines[0], "memory: glibc arenas at most 2, malloc_trim every 600 s")
        self.assertRegex(lines[1], r"^memory: RssAnon 361 -> 290 MiB after malloc_trim \(\d+ ms\), allocated blocks "
                                   r"[1-9]\d*$")

    def test_a_refused_mallopt_is_one_warning_and_the_trim_still_runs(self):
        ticks, libc = Ticks(), FakeLibc(answers=(0,))
        with patch.object(memory, "threading", Threading(ticks)), self.assertLogs("asoplay.memory", "INFO") as logs:
            self.assertTrue(memory.start(libc))
            self.assertTrue(ticks.tick(2), "the trim did not end")
            memory.stop()
        self.assertEqual([(r.levelname, r.getMessage()) for r in logs.records], [
            ("WARNING", "memory: mallopt arena max -> 0, not 1: glibc keeps its default arena limit")])
        self.assertEqual(libc.calls, START + [("malloc_trim", 0)])

    def test_stop_ends_the_thread_on_its_event_without_a_trim(self):
        libc = FakeLibc()
        with self.assertLogs("asoplay.memory", "INFO"):
            memory.start(libc)
        thread = memory._thread
        self.assertTrue(thread.is_alive())
        self.assertEqual((thread.name, thread.daemon), ("asoplay-memory", True))
        memory.stop()
        self.assertFalse(thread.is_alive())
        self.assertIsNone(memory._thread)
        self.assertEqual(libc.calls, START)

    @unittest.skipIf(sys.platform.startswith("linux"), "off Linux only")
    def test_off_linux_it_is_silent(self):
        with patch.object(memory, "_libc", side_effect=AssertionError("glibc loaded off Linux")), \
                self.assertNoLogs("asoplay.memory", "DEBUG"):
            self.assertFalse(memory.start())
            self.assertIsNone(memory._thread)
            memory.stop()

    def test_glibc_goes_through_cdll_with_the_types(self):
        loaded = []

        def cdll(name):
            loaded.append(name)
            return SimpleNamespace(mallopt=SimpleNamespace(), malloc_trim=SimpleNamespace())

        fake = SimpleNamespace(CDLL=cdll, c_int=ctypes.c_int, c_size_t=ctypes.c_size_t)
        with patch.object(memory, "ctypes", fake):
            libc = memory._libc()
        self.assertEqual(loaded, ["libc.so.6"])
        self.assertEqual((libc.mallopt.argtypes, libc.mallopt.restype), ([ctypes.c_int, ctypes.c_int], ctypes.c_int))
        self.assertEqual((libc.malloc_trim.argtypes, libc.malloc_trim.restype), ([ctypes.c_size_t], ctypes.c_int))

    def test_lifecycle_starts_it_first_and_stops_it_last(self):
        tree = ast.parse((ROOT / "core" / "lifecycle.py").read_text(encoding="utf-8"))
        found = {node.name: node.body for node in tree.body if isinstance(node, ast.AsyncFunctionDef)}
        startup = [ast.unparse(node) for node in found["startup"] if not isinstance(node, ast.Expr)
                   or not isinstance(node.value, ast.Constant)]
        self.assertEqual(startup[:2], ["memory.start()", "db.pool_on()"])
        self.assertEqual(ast.unparse(found["shutdown"][-1]), "memory.stop()")


if __name__ == "__main__":
    unittest.main()
