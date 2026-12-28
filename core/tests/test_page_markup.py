"""
Разметка сервера (шаг 3 индексации). Каркас страницы тайтла по снимку — общая фикстура fixtures/title_skeleton (её же
сверяет со страницей design/EDDAS/tests/title-skeleton.test.cjs), подписи — те же, что у страницы (js/app/text.js); без
снимка — прежний noscript. Главная и разделы — плитки из готового ответа каталога, его нет — заглушки; «Похожее» —
рекомендации MAL, без них — выборка по жанрам из записей live; скрытые не входят, 18+ остаются. Head разделов; со
строкой запроса — общая оболочка. Готовый ответ — только кеш на диске до 7 дней, без сети. Заявленному краулеру тайтл
вне кеша — 503 с Retry-After без сети, загрузка в фоне. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import contextlib
import json
import re
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core.classes import http_cache
from core.classes.jikan import catalog as jikan_catalog
from core.classes.jikan import pages
from core.config import animesocial
from core.config.config import SITE_NAME, SITE_URL
from core.functions import site_settings, title_text
from core.modules import (catalog_markup, title_cache, title_links, title_markup, title_pages, title_render,
                          title_snapshot)

FIXTURE = Path(__file__).with_name("fixtures") / "title_skeleton"
RECORD = json.loads((FIXTURE / "record.json").read_text(encoding="utf-8"))
TEXT_JS = Path(__file__).resolve().parents[2] / "design" / "EDDAS" / "js" / "app" / "text.js"
HIDDEN, ADULT = 5114, 9253
TILE = '<a class="ed-tile av-card" href="/anime/1/" data-mal="1">x</a>'


def row(mal_id, title, **extra):
    """Строка ответа каталога в форме Jikan."""
    return {"mal_id": mal_id, "title": title, "type": "TV", "episodes": 12, "duration": "24 min per ep",
            "images": {"jpg": {"large_image_url": f"https://cdn.myanimelist.net/images/anime/{mal_id}.jpg"}}, **extra}


def ids(markup):
    """mal_id плиток по порядку."""
    return [int(mal_id) for mal_id in re.findall(r'data-mal="(\d+)"', markup)]


class PageMarkup(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        title_links._index = None
        social = {"site_url": "https://animesocial.online", "site_name": "AnimeSocial"}
        for p in (patch.object(site_settings, "hidden", side_effect=lambda mal_id: int(mal_id or 0) == HIDDEN),
                  patch.object(site_settings, "adult", side_effect=lambda mal_id: int(mal_id or 0) == ADULT),
                  patch.object(site_settings, "img_hosts", return_value=["cdn.myanimelist.net"]),
                  patch.object(animesocial, "public_view", return_value=social)):
            p.start()
            self.addCleanup(p.stop)

    def test_the_title_skeleton_is_the_shared_fixture_with_the_page_labels(self):
        full = json.loads((FIXTURE / "full.json").read_text(encoding="utf-8"))
        self.assertEqual(title_snapshot.from_full(full["data"]), RECORD["snapshot"])
        self.assertEqual(title_markup.render(RECORD, "") + "\n", (FIXTURE / "server.html").read_text(encoding="utf-8"))
        text = TEXT_JS.read_text(encoding="utf-8")
        for name, labels in (("STATUS_RU", title_text.STATUSES), ("TYPE_RU", title_text.KINDS),
                             ("GENRE_RU", title_text.GENRES)):
            block = re.search(rf"const {name} = {{(.*?)\n}};", text, re.S).group(1)
            self.assertEqual(dict(re.findall(r'"([^"]+)": "([^"]*)"', block)), labels, name)
        block = re.search(r"const GENRE_IDS = {(.*?)\n};", text, re.S).group(1)
        numbers = {quoted or plain: int(n) for quoted, plain, n in re.findall(r'(?:"([^"]+)"|(\w+)): (\d+)', block)}
        self.assertEqual(numbers, title_text.GENRE_IDS)

    def test_a_snapshot_gives_the_skeleton_in_the_page_and_no_snapshot_keeps_the_noscript(self):
        page = title_render.render_title_page(dict(RECORD), TILE).body.decode()
        self.assertIn('<div class="title-page" data-ssr="anime:1535">', page)
        self.assertIn(f'id="avRecs" data-ssr-tiles>{TILE}</div>', page)
        self.assertNotIn("<noscript>", page)
        preload = re.search(r'<script id="av-preload" type="application/json">(.*?)</script>', page, re.S).group(1)
        self.assertEqual(json.loads(preload)["snapshot"], RECORD["snapshot"])
        bare = title_render.render_title_page({**RECORD, "snapshot": None}).body.decode()
        self.assertNotIn("data-ssr", bare)
        self.assertIn("<noscript><h1>Тетрадь смерти</h1>", bare)
        flagged = "".join(title_markup.render({**RECORD, "mal_id": mal_id}, "") for mal_id in (HIDDEN, ADULT))
        self.assertIn('id="avRepostBtn" type="button" hidden>', flagged)
        self.assertIn('class="ed-status ed-status--danger title-adult"', flagged)

    async def test_home_and_sections_take_tiles_from_the_ready_answer_or_draw_skeletons(self):
        rows = [row(1, "One", status="Currently Airing", score=8.1), row(HIDDEN, "Hidden"), row(ADULT, "Adult"),
                row(1, "One again"), row(7, "Clip", type="Music"),
                *(row(100 + n, f"Show {chr(65 + n)}") for n in range(20))]
        answer = AsyncMock(side_effect=lambda path, params=None: {"data": rows} if path == "top/anime" else None)
        with patch.object(jikan_catalog, "ready", answer), \
                patch.object(title_links, "names", AsyncMock(return_value={1: {"russian": "Первый"}})), \
                patch.object(catalog_markup, "utc_now", return_value=datetime(2026, 12, 31, 21, 30)):
            home = await catalog_markup.home()
            top = await catalog_markup.section("top")
            season = await catalog_markup.section("season")
        top_grid = home.split('id="seasonGrid"')[0]
        self.assertEqual(ids(top_grid), [1, ADULT] + list(range(100, 110)))
        self.assertIn('id="topGrid" data-ssr-tiles>', top_grid)
        self.assertIn('alt="Первый"', top_grid)
        self.assertIn('<span class="tile-flag">Онгоинг</span>', top_grid)
        self.assertEqual(home.count("tile-skeleton"), 24)
        self.assertIn('id="seasonGrid" aria-busy="true"', home)
        self.assertEqual((top.count("tile-skeleton"), ids(top)), (24, []))
        self.assertIn('<h1 class="page-head__title" title="Лучшие аниме">', top)
        self.assertIn('title="Сезон: зима 2027"', season)
        answer.assert_any_await("top/anime", {"limit": "18", "filter": "bypopularity"})
        answer.assert_any_await("seasons/2027/winter", {"limit": "18", "sfw": "true"})
        answer.assert_any_await("anime", {"sfw": "true", "limit": "24", "order_by": "score", "sort": "desc",
                                          "min_score": "7", "page": "1"})

    async def test_similar_is_mal_first_then_the_genres_of_live_records(self):
        recs = {"data": [{"entry": {"mal_id": HIDDEN, "title": "Hidden"}}]
                + [{"entry": {"mal_id": 200 + n, "title": f"Rec {n}"}} for n in range(14)]}
        executed = []
        records = [(1535, "Тетрадь смерти", "Death Note", "", 8.6, '["Mystery"]'),
                   (11, "Два жанра", "Two", "", 7.0, '["Mystery", "Suspense"]'),
                   (12, "Один жанр", "One", "", 9.0, '["Mystery"]'),
                   (13, "Другой жанр", "Other", "", 6.0, '["Suspense"]'),
                   (HIDDEN, "Скрытый", "Hidden", "", 9.9, '["Mystery"]'),
                   (ADULT, "Взрослый", "Adult", "", 5.0, '["Mystery"]'),
                   (14, "Без общих", "None", "", 9.5, '["Comedy"]')]
        cursor = SimpleNamespace(execute=lambda sql, *args: executed.append(sql), fetchall=lambda: records)
        connection = SimpleNamespace(cursor=lambda: cursor)
        with patch.object(title_links, "names", AsyncMock(return_value={})), \
                patch.object(title_links, "connect", lambda: contextlib.nullcontext(connection)):
            with patch.object(jikan_catalog, "ready", AsyncMock(return_value=recs)):
                self.assertEqual(ids(await title_links.similar(RECORD)), list(range(200, 212)))
            with patch.object(jikan_catalog, "ready", AsyncMock(return_value={"data": []})):
                by_genre = await title_links.similar(RECORD)
            with patch.object(jikan_catalog, "ready", AsyncMock(side_effect=RuntimeError("cache"))), \
                    self.assertLogs("asoplay.title_links", "INFO"):
                self.assertEqual(await title_links.similar(RECORD), "")
        self.assertEqual(ids(by_genre), [11, 12, 13, ADULT])
        self.assertIn('alt="Два жанра"', by_genre)
        self.assertIn("publish_state = 'live'", executed[0])

    def test_home_and_sections_have_their_heads_and_a_query_keeps_the_plain_shell(self):
        app = FastAPI()
        title_pages.register_shell_routes(app)
        client = TestClient(app)
        with patch.object(title_links, "catalog_tiles", AsyncMock(return_value=TILE)), \
                patch.object(jikan_catalog, "ready", AsyncMock(return_value=None)):
            home, top, filtered = (client.get(path).text for path in ("/", "/top", "/top?type=tv"))
        self.assertIn("<title>AsoPlay — смотреть аниме онлайн в русской озвучке</title>", home)
        self.assertIn(f'<link rel="canonical" href="{SITE_URL}/">', home)
        self.assertIn('data-ssr="home"', home)
        title = f"Лучшие аниме | {SITE_NAME}"
        for line in (f"<title>{title}</title>", f'<meta property="og:title" content="{title}">',
                     '<meta name="description" content="Аниме с высокой оценкой зрителей. Смотреть онлайн." />',
                     f'<link rel="canonical" href="{SITE_URL}/top">',
                     f'<meta property="og:url" content="{SITE_URL}/top">',
                     f'id="g" data-ssr-tiles>{TILE}</div>'):
            self.assertIn(line, top)
        self.assertNotIn("data-ssr", filtered)

    async def test_a_crawler_gets_503_for_a_title_outside_the_cache_and_the_title_loads_in_the_background(self):
        bot = SimpleNamespace(url=SimpleNamespace(query=""), headers={
            "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"})
        with patch.object(title_cache, "load_cached", return_value=None), \
                patch.object(title_cache, "fetch_and_store", AsyncMock()) as fetch, \
                patch.object(title_cache, "opened") as opened:
            page = await title_pages.canonical_title("1535-death-note", bot)
        self.assertEqual((page.status_code, page.headers["Retry-After"], page.headers["X-Robots-Tag"]),
                         (503, "30", "noindex"))
        fetch.assert_not_awaited()
        opened.assert_called_once_with(1535)

    async def test_the_ready_answer_is_the_disk_cache_up_to_a_week_and_never_the_network(self):
        reads = []

        async def cache_read(key, ttl):
            reads.append(ttl)
            return (b'{"data": {"mal_id": 1}}', "application/json", 200) if len(reads) == 1 else None
        with patch.object(http_cache, "cache_read", new=cache_read), \
                patch.object(pages, "_fetch_native", AsyncMock(side_effect=AssertionError("network"))):
            self.assertEqual(await jikan_catalog.ready("anime/1/full"), {"data": {"mal_id": 1}})
            self.assertIsNone(await jikan_catalog.ready("anime/2/full"))
        self.assertEqual(reads, [pages.STALE_TTL] * 2)
        self.assertFalse(pages.CACHE_ONLY.get())


if __name__ == "__main__":
    unittest.main()
