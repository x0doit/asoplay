"""
Суточная уборка хранилища картинок (core/functions/image_cleanup.py): раз в сутки под замком и с отметкой
в aviev_task_runs; картинки, которых 90 дней не брали; файлы без строки и брошенные *.tmp старше часа; объём сверх
предела; перед уборкой — вставка показов; панель видит последнюю уборку и после перезапуска. Без базы: её ответы
подменены.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import os
import shutil
import tempfile
import time
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import AsyncMock, patch

from core.classes import image_store
from core.config import config
from core.functions import image_cleanup, image_upkeep
from core.tests.as_events.lib import FakeConn

NOW = datetime(2026, 11, 17, 0, 31)


class Cleanup(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="asoplay-cleanup-"))
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.rows = {}  # ключ → тип: что «есть в таблице»
        self.last_run = None
        self.lock = 1
        self.removed, self.runs, self.told = [], [], []
        self.conn = FakeConn(self.answer)
        for item in (patch.object(config, "img_dir", lambda: self.dir),
                     patch.object(image_cleanup, "connect", lambda own=False: self.conn),
                     patch.object(image_store, "load_total", lambda: 1000),
                     patch.object(image_upkeep, "remove", lambda rows: self.removed.extend(rows) or len(rows)),
                     patch.object(image_upkeep, "record_run", lambda *args: self.runs.append(args)),
                     patch.object(image_upkeep, "announce", lambda **kw: self.told.append(kw))):
            item.start()
            self.addCleanup(item.stop)

    def answer(self, sql, params):
        """Ответы базы по тексту запроса."""
        if sql.startswith("SELECT GET_LOCK"):
            return [(self.lock,)], 1
        if sql.startswith("SELECT started_at, finished_at FROM aviev_task_runs"):
            return ([self.last_run] if self.last_run else []), 1
        if sql.startswith("SELECT img_key, type FROM aviev_image_store WHERE shown_at <"):
            return [("e" * 64, "image/jpeg")], 1
        if sql.startswith("SELECT img_key FROM aviev_image_store WHERE img_key IN"):
            return [(key,) for key in params if key in self.rows], 1
        return [], 1

    def file(self, name: str, age: float = 0.0) -> Path:
        """Файл в папке хранилища возрастом age секунд."""
        path = self.dir / name[:2] / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"\xff\xd8\xff\x00")
        old = time.time() - age
        os.utime(path, (old, old))
        return path

    def test_a_run_removes_expired_pictures_orphan_files_and_old_temporary_files_and_marks_the_day(self):
        self.rows["a" * 64] = "image/jpeg"
        kept = self.file("a" * 64 + ".jpg", age=10)
        orphan = self.file("b" * 64 + ".png", age=10)
        stale = self.file("c" * 64 + ".jpg.0123abcd.tmp", age=7200)
        fresh = self.file("d" * 64 + ".jpg.4567ef01.tmp", age=60)
        result = image_cleanup.run_once(NOW)
        self.assertEqual(result, {"expired": 1, "orphans": 2, "evicted": 0})
        self.assertEqual([p.exists() for p in (kept, orphan, stale, fresh)], [True, False, False, True])
        self.assertEqual(self.runs, [("image_cleanup", NOW, 1)])
        self.assertEqual(self.told, [{"force": True}])
        self.assertEqual(self.conn.statements("SELECT RELEASE_LOCK"),
                         [("SELECT RELEASE_LOCK(%s)", ("asoplay:image_cleanup",))])

    def test_only_the_store_names_are_touched_even_when_the_folder_is_set_wrong(self):
        foreign = [self.dir / "core" / ("e" * 64 + ".jpg"), self.dir / "ab" / "notes.txt",
                   self.dir / "ab" / ("cd" + "0" * 62 + ".jpg"), self.dir / "ab" / ("ab" + "0" * 62 + ".svg"),
                   self.dir / "ab" / ("ab" + "0" * 62 + ".jpg.1234.tmp"), self.dir / "app.js"]
        for path in foreign:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"x")
            os.utime(path, (time.time() - 9000, time.time() - 9000))
        self.assertEqual(image_cleanup._orphans(), 0)
        self.assertTrue(all(path.exists() for path in foreign))

    def test_a_young_file_without_a_row_is_a_race_and_each_folder_sees_a_fresh_table(self):
        young = self.file("a" * 64 + ".jpg", age=-30)  # записан во время прохода: строка вот-вот появится
        self.file("b" * 64 + ".jpg", age=10)
        self.assertEqual(image_cleanup._orphans(), 1)
        self.assertTrue(young.exists())
        self.assertEqual(self.conn.commits, 2)  # перед каждой из двух папок — новый снимок таблицы

    def test_a_file_that_vanishes_between_reading_the_folder_and_its_stat_is_skipped(self):
        class Gone:
            """Запись папки, чей файл put() только что переименовал."""

            def __init__(self, name):
                self.name, self.path = name, str(self_dir / "ab" / name)

            def is_file(self, follow_symlinks=True):
                return True

            def stat(self):
                raise FileNotFoundError(self.path)

        class Folder(list):
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False
        self_dir = self.dir
        (self.dir / "ab").mkdir()
        entries = Folder([Gone("ab" + "0" * 62 + ".jpg"), Gone("ab" + "0" * 62 + ".jpg.0123abcd.tmp")])
        with patch.object(image_cleanup.os, "scandir", lambda folder: entries):
            self.assertEqual(image_cleanup._orphans(), 0)

    def test_once_a_day_and_never_two_processes_at_once(self):
        self.last_run = (datetime(2026, 11, 17, 0, 30, 5), datetime(2026, 11, 17, 0, 30, 9))
        self.assertIsNone(image_cleanup.run_once(NOW))
        self.last_run = (datetime(2026, 11, 16, 0, 30), datetime(2026, 11, 16, 0, 31))
        self.lock = 0
        self.assertEqual(image_cleanup.run_once(NOW), image_cleanup.BUSY)  # слот не закрыт: повтор на следующем такте
        self.assertEqual((self.removed, self.runs), ([], []))
        self.lock = 1
        self.assertIsNotNone(image_cleanup.run_once(NOW))  # вчерашняя — сегодня можно

    def test_over_the_limit_the_run_also_evicts(self):
        with patch.object(image_store, "load_total", lambda: image_store.LIMIT + 1), \
                patch.object(image_upkeep, "evict", lambda: 7):
            self.assertEqual(image_cleanup.run_once(NOW)["evicted"], 7)

    def test_the_panel_sees_the_last_cleanup_and_eviction_from_the_table(self):
        self.conn.answer = lambda sql, params: ([("image_cleanup", datetime(2026, 11, 17, 0, 31), 4),
                                                 ("image_evict", datetime(2026, 11, 10, 3, 0), 120)], 1)
        self.assertEqual(image_cleanup.last(), {"at": 1794875460, "expired": 4, "evicted": 120,
                                                "evicted_at": 1794279600})
        self.conn.answer = lambda sql, params: ([], 1)
        self.assertEqual(image_cleanup.last(), {"at": None, "expired": 0, "evicted": 0, "evicted_at": None})

    def test_the_next_cleanup_is_at_half_past_midnight_utc(self):
        self.assertEqual(image_cleanup.last_slot(datetime(2026, 11, 17, 0, 29)), datetime(2026, 11, 16, 0, 30))
        self.assertEqual(image_cleanup.seconds_to_next(datetime(2026, 11, 17, 12, 30)), 12 * 3600)


class Daily(unittest.IsolatedAsyncioTestCase):
    async def test_shows_go_to_the_table_before_each_cleanup(self):
        order = []

        async def flush():
            order.append("flush")

        def run_once(now=None):
            order.append("cleanup")

        async def stop(seconds):
            raise asyncio.CancelledError
        with patch.object(image_upkeep, "flush", flush), patch.object(image_cleanup, "run_once", run_once), \
                patch.object(image_cleanup.asyncio, "sleep", AsyncMock(side_effect=stop)):
            with self.assertRaises(asyncio.CancelledError):
                await image_cleanup.daily()
        self.assertEqual(order, ["flush", "cleanup"])


if __name__ == "__main__":
    unittest.main()
