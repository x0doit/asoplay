"""
Каталог тайтлов и русский поиск: mal_id в каталоге, настоящий 404, отказ поставщика — 503; адреса
Shikimori и запасной поиск; жанры маршрута поиска — цифры ASCII (иначе 422), не больше 20 (иначе 400).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/proxy_resilience: вход (core/tests/test_proxy_resilience.py) собирает части по порядку.
"""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from core.api.sections import catalog as catalog_routes, images as image_routes
from core.classes import http_cache, image_proxy, image_store
from core.functions import catalog_ru, image_upkeep
from core.modules import title_cache, title_pages
from core.tests.image_proxy.lib import request


class TitleCatalogTests(unittest.IsolatedAsyncioTestCase):
    async def test_embedded_catalog_keeps_mal_id(self):
        media = {"mal_id": 1535, "title": "Death Note", "score": 8.5, "genres": [{"mal_id": 7, "name": "Mystery"}]}
        fetch = AsyncMock(return_value=(json.dumps({"data": media}).encode(), "application/json", 200))
        with patch.object(title_cache.jikan_catalog, "fetch", fetch), \
                patch.object(title_cache, "_russian", AsyncMock(return_value=("Тетрадь смерти", ""))), \
                patch.object(title_cache, "store_title", side_effect=lambda p, **_: p):  # без сети
            result = await title_cache.fetch_and_store(1535)
        self.assertEqual(result["mal_id"], 1535)
        self.assertEqual(result["score"], 8.5)
        self.assertEqual(result["title_en"], "Death Note")

    async def test_confirmed_404_is_not_replaced_with_reserve(self):
        fetch = AsyncMock(return_value=(b"{}", "application/json", 404))
        with patch.object(title_cache.jikan_catalog, "fetch", fetch):
            self.assertIsNone(await title_cache.fetch_and_store(2))
        fetch.assert_awaited_once()

    async def test_provider_outage_returns_503_not_false_404(self):
        with patch.object(title_cache, "load_cached", return_value=None), \
             patch.object(title_cache, "fetch_and_store", new=AsyncMock(side_effect=HTTPException(503))):
            result = await title_pages.canonical_title("1535", Mock(headers={}))  # 503 — раньше перехода 301; UA нет
        self.assertEqual(result.status_code, 503)
        self.assertEqual(result.headers["X-Robots-Tag"], "noindex")


class RussianSearchTests(unittest.IsolatedAsyncioTestCase):
    async def test_shiki_routes_use_current_origin(self):
        media = {"id": 42310, "russian": "Title", "image": {"preview": "/system/animes/preview/42310.jpg"}}
        fetch = AsyncMock(side_effect=[
            (json.dumps(media).encode(), "application/json", 200),
            (json.dumps([media]).encode(), "application/json", 200),
            (json.dumps([media]).encode(), "application/json", 200),
        ])
        with patch.object(http_cache, "cached_fetch", fetch):
            detail = await catalog_routes.shiki_anime(42310)
            batch = await catalog_routes.shiki_batch("42310")
            search = await catalog_ru.search("Title")  # маршрут /shiki/search — тонкая обёртка над ним
        self.assertEqual(json.loads(detail.body)["id"], 42310)
        self.assertEqual(batch["42310"]["russian"], "Title")
        self.assertEqual(search["data"][0]["id"], 42310)
        self.assertEqual([call.args[1] for call in fetch.await_args_list], [
            "https://shikimori.io/api/animes/42310",
            "https://shikimori.io/api/animes",
            "https://shikimori.io/api/animes",
        ])

    async def test_a_stale_card_is_kept_by_the_browser_briefly(self):
        card = (json.dumps({"id": 1535}).encode(), "application/json", 200)
        with patch.object(http_cache, "cached_fetch", AsyncMock(return_value=card)), \
                patch.object(http_cache, "cache_get", return_value=None):  # отдано устаревшее: свежей записи нет
            stale = await catalog_routes.shiki_anime(1535)
        with patch.object(http_cache, "cached_fetch", AsyncMock(return_value=card)), \
                patch.object(http_cache, "cache_get", return_value=card):
            fresh = await catalog_routes.shiki_anime(1535)
        self.assertEqual((stale.headers["cache-control"], fresh.headers["cache-control"]),
                         (f"public, max-age={catalog_routes.STALE_MAX_AGE}", "public, max-age=86400"))

    async def test_shiki_image_proxy_accepts_current_host_but_not_lookalikes(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "k.jpg"
            path.write_bytes(b"image")
            fetch = AsyncMock(return_value=image_store.Stored(path, "image/jpeg", "k"))
            with patch.object(image_proxy, "fetch", fetch), patch.object(image_upkeep, "_shown", set()):
                image = await image_routes.proxy_img(request(), "https://shikimori.io/system/animes/preview/42310.jpg")
                self.assertEqual(Path(image.path).read_bytes(), b"image")
                with self.assertRaises(HTTPException) as error:
                    await image_routes.proxy_img(request(), "https://shikimori.io.evil.example/image.jpg")
                self.assertEqual(error.exception.status_code, 403)
        fetch.assert_awaited_once()

    async def test_reserve_preserves_ids_titles_and_pagination(self):
        body = {"response": [{"anime_id": 999, "title": "Title", "remote_ids": {"myanimelist_id": 1535},
                              "poster": {"big": "//static.yani.tv/image.webp"}, "year": 2006},
                             {"anime_id": 1000, "title": "No MAL identity"}]}
        reserve = (json.dumps(body).encode(), "application/json", 200)
        fetch = AsyncMock(side_effect=[HTTPException(503), reserve])
        with patch.object(http_cache, "cached_fetch", fetch):
            result = await catalog_ru.search("Title")
        self.assertEqual(result["data"][0]["id"], 1535)
        self.assertEqual(result["data"][0]["russian"], "Title")
        self.assertEqual(len(result["data"]), 1)
        self.assertTrue(result["data"][0]["image"]["original"].startswith("https://"))
        self.assertEqual(fetch.call_args.kwargs["params"], {"q": "Title", "limit": 50, "offset": 0})  # страницы — у нас
        self.assertEqual(result["pagination"], {"current_page": 1, "has_next_page": False, "last_visible_page": 1})

    async def test_broken_reserve_is_not_an_empty_search(self):
        fetch = AsyncMock(return_value=(b"{}", "application/json", 503))
        with patch.object(http_cache, "cached_fetch", fetch):
            with self.assertRaises(HTTPException):  # оба поиска не ответили — сбой, а не «ничего не найдено»
                await catalog_ru.search("Title")


class RussianSearchRouteTests(unittest.TestCase):
    def test_genres_are_ascii_ids_and_at_most_twenty(self):
        app = FastAPI()
        app.include_router(catalog_routes.router)
        client, twenty = TestClient(app), ",".join(str(g) for g in range(1, 21))
        with patch.object(catalog_ru, "search", new=AsyncMock(return_value={"data": []})) as search:
            for genres, status in (("²", 422), ("1,,2", 422), ("0", 422), (twenty + ",21", 400), (twenty, 200)):
                with self.subTest(genres=genres):
                    self.assertEqual(client.get("/shiki/search", params={"q": "т", "genres": genres}).status_code, status)
        self.assertEqual(search.await_args.kwargs["genres"], list(range(1, 21)))  # двадцать — все до одного
