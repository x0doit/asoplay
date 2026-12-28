"""
Большие страницы MAL встроенного каталога: персонажи тайтла — до 20 МБ HTML (One Piece — 10,6 МБ), остальное — до
10 МБ, больше — 502 TOO_LARGE и сутки без новых загрузок (есть устаревший кеш — он). Большой разбор идёт по одному,
память и срок PHP — по размеру страницы, строка в журнал; персонажи живут в кеше сутки. Наружу не ходят, PHP не
запускают: MAL, процесс PHP и кеш на диске подменены.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import HTTPException

from core.classes import http, http_cache
from core.classes.jikan import pages, php_bridge

CHARS = "anime/21/characters"
DESCRIBE = {"url": "https://myanimelist.net/anime/21/One_Piece/characters", "page_size": 0}


def key(path: str, tail: str = "") -> str:
    """Ключ кеша разобранной страницы (tail — pages.REFUSED: отказ сверх предела)."""
    return http_cache.cache_key("PARSE", f"{pages._VERSION}/{path}{tail}", {})


class BigPages(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        php_bridge._workers = asyncio.Semaphore(4)
        php_bridge._big = asyncio.Semaphore(1)
        pages._network = asyncio.Semaphore(2)
        pages._retry_after = 0
        pages._pending.clear()
        offline = AsyncMock(side_effect=AssertionError("сеть из проверки"))
        self.enterContext(patch.object(http, "get_client", new=offline))
        self.enterContext(patch.object(http.MAL_LIMIT, "wait", AsyncMock()))
        self.enterContext(patch.object(php_bridge, "_php_binary", return_value="php"))
        # Кеш на диске — словарь: ключ → (тело, тип, код, время записи); чтение — с учётом срока, как cache_get
        self.disk, self.reads = {}, []
        def cache_get(k, ttl):
            self.reads.append((k, ttl))
            body, ct, status, ts = self.disk.get(k, (None, None, None, -1e12))
            return (body, ct, status) if time.time() - ts <= ttl else None
        self.enterContext(patch.object(http_cache, "cache_get", side_effect=cache_get))
        self.enterContext(patch.object(http_cache, "cache_put", side_effect=lambda k, body, ct, status=200:
                                       self.disk.__setitem__(k, (body, ct, status, time.time()))))
        self.enterContext(patch.object(http_cache, "cache_drop",
                                       side_effect=lambda k: self.disk.pop(k, None) is not None))
        self.seen = []  # задания PHP: (режим, memory_limit, идёт ли большой разбор)

        async def exec_(*args, **_):
            """Процесс PHP: describe — адрес страницы MAL, parse — один персонаж."""
            limit = next(a for a in args if str(a).startswith("memory_limit="))
            async def communicate(data=None):
                task = json.loads(data)
                self.seen.append((task["mode"], limit, php_bridge._big.locked()))
                answer = DESCRIBE if task["mode"] == "describe" else {"data": [{"mal_id": 1}], "has_next_page": False}
                return json.dumps(answer).encode(), b""
            return Mock(returncode=0, communicate=communicate)
        self.enterContext(patch.object(php_bridge.asyncio, "create_subprocess_exec", new=exec_))

    async def asyncTearDown(self):
        await pages.shutdown()

    def mal(self, size: int):
        """MAL отдаёт страницу в size байт."""
        page = SimpleNamespace(status_code=200, content=b"<" * size, text="<html>")
        return patch.object(http, "request", new=AsyncMock(return_value=page))

    def test_memory_and_time_follow_the_page_size(self):
        self.assertEqual(php_bridge.limits(0), ("128M", 8))
        self.assertEqual(php_bridge.limits(php_bridge.BIG), ("128M", 8))
        self.assertEqual(php_bridge.limits(10_642_455)[0], "352M")  # One Piece: пик Zend 136 МиБ
        self.assertAlmostEqual(php_bridge.limits(10_642_455)[1], 17.96, places=2)
        self.assertEqual(php_bridge.limits(pages.CHARACTERS_LIMIT), ("640M", 32))
        self.assertEqual(pages.CHARACTERS_LOAD, 54)

    async def test_a_big_characters_page_is_parsed_alone_by_its_size_and_kept_a_day(self):
        with self.mal(12_000_000) as request, self.assertLogs("asoplay.catalog", "INFO") as logs:
            self.assertEqual((await pages._native(CHARS, {}))["data"], [{"mal_id": 1}])
        self.assertEqual(self.seen, [("describe", "memory_limit=128M", False), ("parse", "memory_limit=384M", True)])
        self.assertIn("12000000 bytes", logs.output[0])
        self.assertIn((key(CHARS), 86400), self.reads)
        with self.mal(12_000_000) as again:
            await pages._native(CHARS, {})  # второй раз — из кеша
        self.assertEqual((request.await_count, again.await_count), (1, 0))

    async def test_a_small_page_keeps_the_old_memory_and_queue(self):
        with self.mal(500_000):
            await pages._native("anime/21", {})
        self.assertEqual(self.seen[-1], ("parse", "memory_limit=128M", False))
        self.assertIn((key("anime/21"), 3600), self.reads)

    async def test_over_the_limit_is_refused_for_a_day_without_the_network(self):
        with self.mal(pages.CHARACTERS_LIMIT + 1) as request:
            for _ in range(2):
                with self.assertRaises(HTTPException) as refused:
                    await pages._native(CHARS, {})
                self.assertEqual((refused.exception.status_code, refused.exception.detail), (502, pages.TOO_LARGE))
            self.disk[key(CHARS)] = (b'{"data":[2]}', "application/json", 200, time.time() - 2 * 86400)
            self.assertEqual(await pages._native(CHARS, {}), {"data": [2]})  # устаревший кеш — лучше отказа
        self.assertEqual(request.await_count, 1)
        self.assertEqual([m for m, *_ in self.seen], ["describe"])  # разбирать не стали
        self.assertEqual(self.disk[key(CHARS, pages.REFUSED)][:3], (b"", "text/plain", 502))
        self.assertEqual(pages.forget_title(21), 2)  # сброс тайтла в панели стирает и отказ
        self.assertNotIn(key(CHARS, pages.REFUSED), self.disk)

    async def test_other_pages_keep_the_ten_megabyte_limit(self):
        with self.mal(pages.LIMIT + 1), self.assertRaises(HTTPException) as refused:
            await pages._native("anime/21", {})
        self.assertEqual(refused.exception.detail, pages.TOO_LARGE)
        with self.mal(pages.LIMIT + 1):
            await pages._native(CHARS, {})  # персонажам те же 10 МБ — не предел
        self.assertEqual(self.seen[-1], ("parse", "memory_limit=320M", True))


if __name__ == "__main__":
    unittest.main()
