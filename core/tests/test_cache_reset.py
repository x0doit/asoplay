"""
Кнопка «Сбросить кеш» в панели Anime Social (core/admin/titles.py). jikan_catalog.forget_title стирает с диска кеш
карточки тайтла, его персонажей, рекомендаций и страниц серий — ровно те записи, что пишет сам каталог, — и не трогает
записи другого тайтла; http_cache.forget_shiki_title — карточку Shikimori. Записи — настоящими путями: каталога
(pages._native, страница MAL подменена) и Shikimori (http_cache.cached_fetch, апстрим подменён). Кеш — во временной
папке (config.CACHE_DIR). Без сети и базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

import httpx

from core.classes import http, http_cache
from core.classes.jikan import catalog as jikan_catalog, pages
from core.config import config

A, B = 52991, 1535  # тайтл, кеш которого сбрасывают, и соседний


class CacheReset(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(config, "CACHE_DIR", self.dir))  # disk_cache берёт папку при каждом вызове
        for state in (pages._pending, http_cache._pending_fetches, http_cache._upstream_retry_after,
                      http_cache._rate_limited, http_cache._upstream_connect_failures):
            state.clear()
        self.enterContext(patch.object(http, "get_client", new=AsyncMock(side_effect=AssertionError("сеть из проверки"))))

    def files(self):
        """Файлы кеша: тело записи и её .meta."""
        return sorted(p.name for p in self.dir.rglob("*") if p.is_file())

    async def test_the_title_reset_drops_what_the_catalog_wrote_for_it_and_only_that(self):
        written = [(f"anime/{A}/full", {}), (f"anime/{A}/characters", {}), (f"anime/{A}/recommendations", {}),
                   (f"anime/{A}/episodes", {"page": 1}), (f"anime/{A}/episodes", {"page": 2})]
        with patch.object(pages, "_fetch_native", new=AsyncMock(return_value={"data": []})):
            for path, params in written + [(f"anime/{B}/full", {})]:
                await pages._native(path, params)
        self.assertEqual(len(self.files()), 2 * (len(written) + 1))
        self.assertEqual(jikan_catalog.forget_title(A), len(written))  # так зовёт панель: через catalog
        key = http_cache.cache_key("PARSE", f"{pages._VERSION}/anime/{B}/full", {})
        self.assertEqual(self.files(), sorted([key, key + ".meta"]))  # тайтл B — на месте
        self.assertEqual(jikan_catalog.forget_title(A), 0)  # второй раз стирать нечего

    async def test_the_shikimori_card_reset(self):
        url = f"{http_cache.SHIKI_ORIGIN}/api/animes/{A}"
        client = Mock(request=AsyncMock(return_value=httpx.Response(200, json={"russian": "Фрирен"})))
        with (patch.object(http, "get_client", new=AsyncMock(return_value=client)),
              patch.object(http.vpn_bridge, "is_active", return_value=False)):
            await http_cache.cached_fetch("GET", url, ttl=86400, timeout=10, headers=http_cache.SHIKI_HEADERS)
        self.assertEqual(len(self.files()), 2)
        self.assertTrue(http_cache.forget_shiki_title(A))
        self.assertEqual(self.files(), [])
        self.assertFalse(http_cache.forget_shiki_title(A))


if __name__ == "__main__":
    unittest.main()
