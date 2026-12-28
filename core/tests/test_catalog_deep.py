"""
Глубокая страница каталога: список тайтлов, не уложившийся в ответ, дособирается в фоне — 503 с Retry-After, повтор
того же запроса ждёт ту же сборку; потолка глубины нет; места заняты — 503 без новой сборки; ошибка упавшей сборки —
один раз следующему запросу, дальше новая сборка; пустая страница MAL — конец списка; страницы списков MAL с третьей
живут 6 часов. Наружу не ходят.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from core.classes import http, http_cache
from core.classes.jikan import catalog as j, pages, scans

ROWS = [{"mal_id": n, "rating": "PG-13"} for n in range(1, 501)]  # десять страниц MAL по 50 строк
PREPARING = (503, {"Retry-After": "10"})


def mal_page(number: int) -> dict:
    """Страница MAL number из ROWS."""
    start = (number - 1) * 50
    return {"data": ROWS[start:start + 50], "has_next_page": start + 50 < len(ROWS)}


class DeepCatalogTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        scans._scans.clear()
        scans._waiting.clear()
        scans._failed.clear()
        pages._pending.clear()
        offline = AsyncMock(side_effect=AssertionError("сеть из проверки"))
        self.enterContext(patch.object(http, "get_client", new=offline))
        saved = (j._hidden, j._visible)
        self.addCleanup(lambda: j.register_title_filter(hidden=saved[0], visible=saved[1]))
        j.register_title_filter(hidden=lambda mal_id: False, visible=lambda items: items)
        self.gate = asyncio.Event()  # страницу 3 и дальше MAL «отдаёт» только после gate: ответ упирается в бюджет
        self.native = AsyncMock(side_effect=self.slow_mal)
        self.enterContext(patch.object(j, "_native", new=self.native))

    async def asyncTearDown(self):
        await j.shutdown()

    async def slow_mal(self, path, p):
        """Страница MAL; с третьей — после gate."""
        if p["page"] >= 3:
            await self.gate.wait()
        return mal_page(p["page"])

    def pages_read(self) -> list:
        """Номера страниц MAL, которые читал каталог."""
        return [c.args[1]["page"] for c in self.native.await_args_list]

    async def test_deep_page_keeps_building_and_the_repeat_gets_it(self):
        with self.assertRaises(HTTPException) as e:
            await j.fetch("anime", {"page": 10, "limit": 24, "sfw": "true"}, timeout=0.01)
        self.assertEqual((e.exception.status_code, e.exception.headers), PREPARING)
        self.assertEqual(len(scans._scans), 1)  # сборка не отменена: ждёт страницу 3
        self.gate.set()
        # Тот же запрос в другой записи (строки вместо чисел, «_» браузера) — та же сборка
        content, _, status = await j.fetch("anime", {"sfw": "true", "limit": "24", "page": "10", "_": "1"}, timeout=5)
        self.assertEqual(status, 200)
        self.assertEqual([x["mal_id"] for x in json.loads(content)["data"]], list(range(217, 241)))
        self.assertEqual(self.pages_read(), [1, 2, 3, 4, 5])
        self.assertEqual((scans._scans, scans._waiting), ({}, {}))

    async def test_no_depth_ceiling_and_busy_places_answer_503_without_a_build(self):
        for page, builds in ((101, 1), (10, 2), (12, 2)):  # 101 × 24 строк — тоже фоном; третьей сборки нет
            with self.subTest(page=page), self.assertRaises(HTTPException) as e:
                await j.fetch("top/anime", {"page": page, "limit": 24}, timeout=0.01)
            self.assertEqual((e.exception.status_code, e.exception.headers), PREPARING)
            self.assertEqual(len(scans._scans), builds)
        self.assertEqual(self.pages_read(), [1, 2, 3] * 3)  # третий читал страницы MAL сам: они ложатся в кеш

    async def test_failed_background_build_answers_once(self):
        failures = [HTTPException(504, "Catalog worker timed out")]
        async def mal(path, p):
            """Страница 3 в первый раз падает после gate — как зависшая страница MAL."""
            if p["page"] == 3 and failures:
                await self.gate.wait()
                raise failures.pop()
            return mal_page(p["page"])
        self.native.side_effect = mal
        with self.assertRaises(HTTPException) as e:
            await j.fetch("anime", {"page": 10, "limit": 24}, timeout=0.01)
        self.assertEqual(e.exception.status_code, 503)
        build, = scans._scans.values()
        self.gate.set()
        await asyncio.wait([build])  # упала, когда её никто не ждал
        with self.assertRaises(HTTPException) as e:
            await j.fetch("anime", {"page": 10, "limit": 24}, timeout=5)
        self.assertEqual((e.exception.status_code, e.exception.detail), (504, "Catalog worker timed out"))
        self.assertEqual((await j.fetch("anime", {"page": 10, "limit": 24}, timeout=5))[2], 200)  # новая сборка

    async def test_failure_its_waiter_got_is_not_kept(self):
        # Пауза MAL после 429 — 503 без Retry-After, как была; ждавший получил её сам, хранить нечего — новая сборка
        paused = HTTPException(503, "MyAnimeList rate limit; retry shortly")
        self.native.side_effect = [paused, *map(mal_page, range(1, 6))]
        with self.assertRaises(HTTPException) as e:
            await j.fetch("anime", {"page": 10, "limit": 24}, timeout=5)
        self.assertEqual((e.exception.status_code, e.exception.headers), (503, None))
        self.assertEqual((scans._scans, scans._failed), ({}, {}))
        self.assertEqual((await j.fetch("anime", {"page": 10, "limit": 24}, timeout=5))[2], 200)

    async def test_empty_mal_page_ends_the_list(self):
        self.native.side_effect = [mal_page(1), {"data": [], "has_next_page": True}, mal_page(3)]
        result = await j.catalog("top/anime", {"page": 4, "limit": 24})
        self.assertEqual((result["data"], result["pagination"]["has_next_page"]), ([], False))
        self.assertEqual(self.pages_read(), [1, 2])

    async def test_deep_mal_list_pages_live_six_hours(self):
        ttls = []
        cached = (json.dumps({"data": [], "has_next_page": False}).encode(), "application/json", 200)
        def cache_get(key, ttl):
            """Кеш есть всегда; срок запоминается."""
            ttls.append(ttl)
            return cached
        with patch.object(http_cache, "cache_get", side_effect=cache_get):
            for path, page in (("anime", 1), ("anime", 2), ("anime", 3), ("top/anime", 40), ("anime/5/episodes", 3)):
                await pages._native(path, {"page": page})
        self.assertEqual(ttls, [900, 900, 6 * 3600, 6 * 3600, 900])


if __name__ == "__main__":
    unittest.main()
