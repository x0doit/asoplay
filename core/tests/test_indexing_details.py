"""
Мелочи индексации: HTML-страницы (тайтл, оболочка SPA, жанр, личные разделы, профиль, старые адреса) отвечают на HEAD
тем же, что на GET, — тот же код, тип, длина и переход, но без тела; в JSON-LD страницы тайтла нет оценки каталога
(aggregateRating), а оценка для приложения остаётся в #av-preload; в карте сайта нет lastmod. В разметке WebSite — адрес
сайта, /catalog закрыт от выдачи, несуществующий по ответу каталога тайтл отдаётся краулеру с 404, а сбой — с 503.
Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import contextlib
import json
import re
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from core.classes.jikan import catalog as jikan_catalog
from core.config.config import SITE_NAME, SITE_URL
from core.functions import site_settings
from core.modules import profile_pages, seo, title_cache, title_links, title_pages, title_render

INFO = {"mal_id": 1535, "slug": "death-note", "title_ru": "Тетрадь смерти", "synopsis": "A notebook.", "year": 2006,
        "kind": "TV", "episodes_total": 37, "score": 8.62}


class IndexingDetails(unittest.TestCase):
    def test_html_pages_answer_head_like_get_without_a_body(self):
        app = FastAPI()
        app.include_router(title_pages.router)
        app.include_router(profile_pages.router)
        title_pages.register_shell_routes(app)
        client = TestClient(app)
        with patch.object(title_cache, "load_cached", return_value=dict(INFO)), \
                patch.object(title_cache, "stale", return_value=False), \
                patch.object(site_settings, "hidden", return_value=False), \
                patch.object(profile_pages, "resolve_handle", return_value=None), \
                patch.object(title_links, "catalog_tiles", AsyncMock(return_value="")):
            for path, status in (("/anime/1535-death-note/", 200), ("/anime/1535", 301), ("/", 200), ("/top", 200),
                                 ("/genre/1/action", 200), ("/my/favorites", 200), ("/watching?x=1", 301),
                                 ("/@nobody", 404)):
                get, head = client.get(path, follow_redirects=False), client.head(path, follow_redirects=False)
                self.assertEqual((get.status_code, head.status_code), (status, status), path)
                self.assertEqual(head.content, b"", path)
                for name in ("content-type", "content-length", "location"):
                    self.assertEqual(head.headers.get(name), get.headers.get(name), f"{path} {name}")

    def test_no_catalog_rating_in_the_markup_and_no_lastmod_in_the_sitemap(self):
        page = title_render.render_title_page(dict(INFO)).body.decode()
        ld = json.loads(re.search(r'<script type="application/ld\+json">(.*?)</script>', page).group(1))
        self.assertNotIn("aggregateRating", ld)
        self.assertEqual(ld["numberOfEpisodes"], 37)
        self.assertIn('"score": 8.62', page.split('<script id="av-preload"', 1)[1])

        rows = [(1535, "death-note"), (52991, "frieren")]
        cursor = SimpleNamespace(execute=lambda *_: None, fetchall=lambda: rows)
        with patch.object(seo, "connect", lambda: contextlib.nullcontext(SimpleNamespace(cursor=lambda: cursor))), \
                patch.object(site_settings, "hidden", lambda mal_id: mal_id == 52991):
            xml = asyncio.run(seo.sitemap()).body.decode()
        self.assertNotIn("lastmod", xml)
        self.assertIn(f"<loc>{title_cache.canonical_url(1535, 'death-note')}</loc>", xml)
        self.assertNotIn("frieren", xml)

    def test_site_address_in_the_website_markup_and_the_catalog_stays_out_of_search(self):
        app = FastAPI()
        title_pages.register_shell_routes(app)
        page = TestClient(app).get("/catalog").text
        self.assertNotIn("example.com", page)
        self.assertIn(f'"url": "{SITE_URL}/"', page)
        self.assertIn(f"<title>Каталог аниме | {SITE_NAME}</title>", page)
        self.assertIn('<meta name="robots" content="noindex, follow" />', page)

    def test_only_adult_title_pages_carry_the_rating_mark(self):
        mark = '<meta name="rating" content="adult">'
        with patch.object(site_settings, "adult", side_effect=lambda mal_id: mal_id == 9):
            for extra, marked in (({}, False), ({"mal_id": 9}, True), ({"genres": ["Hentai"]}, True),
                                  ({"genres": ["Erotica"]}, True), ({"genres": ["Ecchi"]}, False)):
                page = title_render.render_title_page({**INFO, **extra}).body.decode()
                self.assertEqual(mark in page, marked, extra)

    def test_genre_pages_and_further_section_pages_are_drawn_from_ready_answers(self):
        app = FastAPI()
        title_pages.register_shell_routes(app)
        client = TestClient(app)
        answers = {"genres/anime": {"data": [{"mal_id": 4, "name": "Comedy", "count": 2},
                                             {"mal_id": 49, "name": "Erotica", "count": 1}]}}
        listing = {"data": [], "pagination": {"last_visible_page": 3}}
        with patch.object(jikan_catalog, "ready", AsyncMock(side_effect=lambda p, q=None: answers.get(p, listing))), \
                patch.object(title_links, "catalog_tiles", AsyncMock(return_value='<a class="av-card">x</a>')):
            comedy = client.get("/genre/4/comedy").text
            self.assertIn("Жанр: Комедия</h1>", comedy)
            self.assertIn(f'<link rel="canonical" href="{SITE_URL}/genre/4/comedy">', comedy)
            self.assertNotIn('content="adult"', comedy)
            self.assertIn('content="adult"', client.get("/genre/49/erotica").text)
            moved = client.get("/genre/4/action", follow_redirects=False)
            self.assertEqual((moved.status_code, moved.headers["location"]), (301, "/genre/4/comedy"))
            second = client.get("/top?page=2").text
            self.assertIn(f"<title>Лучшие аниме — страница 2 | {SITE_NAME}</title>", second)
            self.assertIn('data-ssr="catalog:top:2"', second)
            self.assertIn('href="/top?page=3">3</a>', second)
            self.assertNotIn("data-ssr", client.get("/top?page=2&type=tv").text)


class MissingTitle(unittest.IsolatedAsyncioTestCase):
    async def test_only_the_catalog_answer_no_makes_a_title_missing_for_a_day(self):
        title_cache._missing.clear()
        self.addCleanup(title_cache._missing.clear)
        with patch.object(jikan_catalog, "fetch", AsyncMock(return_value=(b"", "", 500))):
            with self.assertRaises(HTTPException):
                await title_cache.fetch_and_store(77)
        self.assertFalse(title_cache.known_missing(77))
        with patch.object(jikan_catalog, "fetch", AsyncMock(return_value=(b"", "", 404))):
            self.assertIsNone(await title_cache.fetch_and_store(77))
        self.assertTrue(title_cache.known_missing(77))
        title_cache._missing[77] -= title_cache.MISSING_TTL
        self.assertFalse(title_cache.known_missing(77))


if __name__ == "__main__":
    unittest.main()
