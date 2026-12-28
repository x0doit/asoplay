"""
Уход за хранилищем картинок (core/functions/image_upkeep.py): показы — в памяти и одной вставкой, с пределом
ключей; удаление — сначала строки, потом файлы; сверх предела объёма — самые давние первыми, пока не останется LOW,
с отметкой прохода и кадром панели (не чаще раза в минуту, кроме важного). Суточная уборка — test_image_cleanup.py.
Без базы: её ответы подменены.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core.classes import image_store
from core.config import config
from core.functions import image_upkeep
from core.tests.as_events.lib import FakeConn

ANNOUNCE = image_upkeep.announce  # настоящий: в проверках он подменён


class Upkeep(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="asoplay-upkeep-"))
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.answer = lambda sql, params: ([], 1)
        self.told = []
        self.conn = FakeConn(lambda sql, params: self.answer(sql, params))
        for item in (patch.object(config, "img_dir", lambda: self.dir), patch.object(image_upkeep, "_shown", set()),
                     patch.object(image_upkeep, "connect", lambda: self.conn),
                     patch.object(image_store, "connect", lambda: self.conn),
                     patch.object(image_upkeep, "announce", lambda **kw: self.told.append(kw))):
            item.start()
            self.addCleanup(item.stop)

    def file(self, key: str, body: bytes = b"\xff\xd8\xff" + b"\x00" * 7) -> Path:
        """Файл картинки в хранилище."""
        path = image_store.file_of(key, "image/jpeg")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
        return path

    async def test_shows_are_kept_in_memory_and_written_in_one_go_in_parts_of_a_thousand(self):
        keys = [f"{n:064d}" for n in range(1500)]
        for key in keys + keys[:10]:
            image_upkeep.shown(key)
        self.assertEqual(await image_upkeep.flush(), 1500)
        updates = self.conn.statements("UPDATE aviev_image_store SET shown_at")
        self.assertEqual([len(params) - 1 for _, params in updates], [1000, 500])
        self.assertEqual((image_upkeep._shown, await image_upkeep.flush()), (set(), 0))

    async def test_reaching_the_key_limit_asks_for_a_write_at_once(self):
        wake = asyncio.Event()
        with patch.object(image_upkeep, "_wake", wake), patch.object(image_upkeep, "SHOWN_MAX", 3):
            for key in ("a", "b"):
                image_upkeep.shown(key)
            self.assertFalse(wake.is_set())
            image_upkeep.shown("c")
            self.assertTrue(wake.is_set())

    def test_removing_deletes_rows_before_files_and_a_missing_file_is_not_an_error(self):
        kept, gone = self.file("a" * 64), self.file("b" * 64)
        at_delete = []
        self.answer = lambda sql, params: (at_delete.append(gone.exists()) if sql.startswith("DELETE") else None,
                                           ([], 1))[1]
        self.assertEqual(image_upkeep.remove([("b" * 64, "image/jpeg", 10), ("c" * 64, "image/png", 5)]), 2)
        self.assertEqual((kept.exists(), gone.exists()), (True, False))
        (sql, params), = self.conn.statements("DELETE FROM aviev_image_store")
        self.assertEqual(params, ("b" * 64, "c" * 64))
        self.assertEqual(at_delete, [True])  # строки ушли, пока файл ещё лежал
        self.assertEqual(image_upkeep.remove([]), 0)

    def test_over_the_limit_the_least_recently_shown_go_until_low_is_left(self):
        sizes = iter([300, 300, 120])  # SUM до уборки, после первой пачки (строки ещё не ушли в подмене), после второй

        def answer(sql, params):
            if sql.startswith("SELECT COALESCE(SUM(bytes)"):
                return [(next(sizes),)], 1
            if sql.startswith("SELECT img_key, type, bytes FROM aviev_image_store ORDER BY shown_at"):
                return [(k * 64, "image/jpeg", 60) for k in "abcde"], 1
            return [], 1
        self.answer = answer
        for key in "abcde":
            self.file(key * 64)
        self.assertEqual(image_upkeep.evict(target=150), 6)
        deleted = [params for _, params in self.conn.statements("DELETE FROM aviev_image_store")]
        self.assertEqual(deleted, [("a" * 64, "b" * 64, "c" * 64)] * 2)
        self.assertFalse(image_store.file_of("a" * 64, "image/jpeg").exists())
        self.assertTrue(image_store.file_of("e" * 64, "image/jpeg").exists())
        (_, params), = self.conn.statements("INSERT INTO aviev_task_runs")
        self.assertEqual((params[0], params[3]), ("image_evict", 6))
        self.assertEqual(self.told, [{"force": True}])

    def test_a_second_cleanup_while_one_runs_does_nothing(self):
        with image_upkeep._evicting:
            self.assertEqual(image_upkeep.evict(target=0), 0)
        self.assertEqual(self.conn.sql, [])

    def test_the_panel_frame_goes_at_most_once_a_minute_unless_it_matters(self):
        sent = []
        with patch.object(image_upkeep, "_announced", [0.0]), \
                patch("core.functions.realtime.hub.later_from_thread", lambda delay, fn: sent.append(fn) or True):
            for force in (False, False, True):
                ANNOUNCE(force=force)
        self.assertEqual(len(sent), 2)  # второй без force — раньше минуты, не ушёл

    async def test_startup_hooks_the_store_limit_and_shutdown_writes_what_is_left(self):
        with patch.object(image_store, "over_limit", image_store.over_limit):
            await image_upkeep.startup()
            self.assertIs(image_store.over_limit, image_upkeep._evict_soon)
            image_upkeep.shown("k" * 64)
            await image_upkeep.shutdown()
        self.assertEqual(len(self.conn.statements("UPDATE aviev_image_store SET shown_at")), 1)


if __name__ == "__main__":
    unittest.main()
