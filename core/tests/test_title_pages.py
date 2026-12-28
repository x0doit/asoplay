"""
Страницы тайтлов: кеш пишет только сервер из своего каталога. Маршрута, через который браузер записывал страницу,
нет; русское название — с Shikimori, свежесть ответа — по ключу самой карточки (cache_key без params и тела): не
ответил (сбой, пауза после 429, на паузе отдан устаревший ответ) — прежнее название, а без него — пусто на RU_RETRY;
404 — названия нет, на неделю; срок записи — тот, что передан (store_title на поддельной базе); устаревшая страница
отдаётся из кеша и обновляется в фоне — один раз на тайтл и не больше REFRESH_PER_MINUTE в минуту; каталог
недоступен — запись остаётся прежней, попытка — при следующем заходе; адрес без slug или со старым slug ведёт 301 на
канонический со строкой запроса как есть; тайтл, открытый в приложении (ответ 200 карточки Shikimori), грузится в
фоне, если записи нет или она устарела, — не больше OPENED_PER_MINUTE в минуту, долю тратит только назначенная
загрузка. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import contextlib
import json
import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import HTTPException
from fastapi.responses import HTMLResponse

from core.api.sections import catalog as catalog_routes
from core.classes import http_cache
from core.classes.jikan import catalog as jikan_catalog
from core.modules import title_cache, title_pages, title_render, title_store

JIKAN = {"data": {"mal_id": 1535, "title": "Death Note", "title_english": "Death Note", "title_japanese": "デスノート",
                  "synopsis": "A notebook.", "images": {"jpg": {"large_image_url": "https://cdn.myanimelist.net/1.jpg"}},
                  "year": 2006, "type": "TV", "status": "Finished Airing", "episodes": 37, "score": 8.62,
                  "genres": [{"name": "Mystery"}], "studios": [{"name": "Madhouse"}]}}
NOW = datetime(2026, 11, 2, 12, 0)


def page(fresh_until):
    return {"mal_id": 1535, "slug": "death-note", "fresh_until": fresh_until}


def req(query=""):
    """Запрос для canonical_title: маршрут читает из него строку запроса и User-Agent (его нет — не краулер)."""
    return SimpleNamespace(url=SimpleNamespace(query=query), headers={})


class Fresh(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        title_cache._refreshing.clear()
        title_cache._refreshed_at.clear()
        title_cache._opened_at.clear()
        title_cache._checking.clear()
        for p in (patch.object(title_store, "utc_now", return_value=NOW),
                  patch.object(title_render, "render_title_page", side_effect=lambda *a: HTMLResponse("page")),
                  patch.object(title_pages.site_settings, "hidden", return_value=False)):
            p.start()
            self.addCleanup(p.stop)

    async def settle(self):
        while title_cache._tasks:
            await asyncio.gather(*list(title_cache._tasks), return_exceptions=True)


class FromTheCatalogOnly(Fresh):
    def test_the_browser_record_route_is_gone(self):
        paths = {getattr(route, "path", "") for route in title_pages.router.routes}
        self.assertNotIn("/title-pages/record", paths)
        self.assertFalse(hasattr(title_pages, "RecordIn"))

    async def test_a_page_comes_from_jikan_with_the_russian_title_from_shikimori(self):
        stored = []

        async def jikan(path, timeout=10):
            return json.dumps(JIKAN).encode(), "application/json", 200

        async def shiki(method, url, **_):
            self.assertTrue(url.endswith("/api/animes/1535"))
            return json.dumps({"russian": "Тетрадь смерти"}).encode(), "application/json", 200
        with patch.object(jikan_catalog, "fetch", jikan), patch.object(http_cache, "cached_fetch", shiki), \
                patch.object(http_cache, "cache_get", return_value=(b"", "application/json", 200)) as fresh, \
                patch.object(title_cache, "store_title", side_effect=lambda p, **_: stored.append(p) or {"slug": "x"}):
            await title_cache.fetch_and_store(1535)  # cache_get: ответ свежий, не отданный на паузе
        fresh.assert_called_once_with(http_cache.cache_key("GET", f"{http_cache.SHIKI_ORIGIN}/api/animes/1535"), 86400)
        (payload,) = stored
        self.assertEqual((payload["title_ru"], payload["title_en"], payload["episodes_total"]),
                         ("Тетрадь смерти", "Death Note", 37))
        self.assertEqual(payload["genres"], ["Mystery"])

    async def test_without_shikimori_the_page_keeps_the_catalog_title(self):
        stored = []

        async def jikan(path, timeout=10):
            return json.dumps(JIKAN).encode(), "application/json", 200

        async def shiki(*_, **__):
            raise OSError("shikimori is down")
        with patch.object(jikan_catalog, "fetch", jikan), patch.object(http_cache, "cached_fetch", shiki), \
                patch.object(title_cache, "load_cached", return_value=None), \
                patch.object(title_cache, "store_title", side_effect=lambda p, **_: stored.append(p) or {"slug": "x"}):
            await title_cache.fetch_and_store(1535)
        self.assertEqual((stored[0]["title_ru"], stored[0]["title_en"]), ("", "Death Note"))

    async def test_a_shikimori_pause_keeps_the_old_russian_title_or_retries_soon(self):
        stored = []

        async def jikan(path, timeout=10):
            return json.dumps(JIKAN).encode(), "application/json", 200

        def answer(status=None, russian="", fresh=True):
            """Ответ кеша запросов: status=None — пауза без устаревшего кеша (сразу 503); fresh=False — на паузе отдан
            устаревший ответ (свежей записи в кеше нет)."""
            card = (json.dumps({"russian": russian}).encode(), "application/json", status)
            fetch = AsyncMock(side_effect=HTTPException(503, "paused")) if status is None else AsyncMock(return_value=card)
            return [patch.object(http_cache, "cached_fetch", fetch),
                    patch.object(http_cache, "cache_get", return_value=card if fresh else None)]
        week, soon = title_cache.TTL_FRESH, title_cache.RU_RETRY
        cases = [(answer(), None, ("", soon)),  # новый тайтл на паузе — пусто, но ненадолго
                 (answer(200, "Тетрадь смерти"), None, ("Тетрадь смерти", week)),  # пауза прошла
                 (answer(), "Тетрадь смерти", ("Тетрадь смерти", week)),  # снова пауза — прежнее название остаётся
                 (answer(200, "", fresh=False), "Новое шоу", ("Новое шоу", week)),  # устаревшая карточка без названия
                 (answer(200, "", fresh=False), None, ("", soon)),
                 (answer(200, ""), None, ("", week)),  # свежий ответ: у Shikimori названия правда нет
                 (answer(404), None, ("", week))]  # тайтла у Shikimori нет — это не сбой
        store = patch.object(title_cache, "store_title",
                             side_effect=lambda p, **kw: stored.append((p["title_ru"], kw["fresh_for"])) or {"slug": "x"})
        with patch.object(jikan_catalog, "fetch", jikan), store:
            for patches, before, _ in cases:
                with contextlib.ExitStack() as stack:
                    for p in patches + [patch.object(title_cache, "load_cached", return_value=before and {"title_ru": before})]:
                        stack.enter_context(p)
                    await title_cache.fetch_and_store(1535)
        self.assertEqual(stored, [expected for *_, expected in cases])

    def test_storing_keeps_the_period_it_is_given_and_skips_the_refresh_queue(self):
        sql = []

        class Cursor:
            def execute(self, query, params=()):
                sql.append((" ".join(query.split()), params))

            def fetchone(self):
                return None

        class Conn:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def cursor(self):
                return Cursor()

            def commit(self):
                pass
        with patch.object(title_store, "connect", return_value=Conn()):
            title_cache.store_title({"mal_id": 1535, "title_en": "Death Note"})
            title_cache.store_title({"mal_id": 1535, "title_en": "Death Note"}, fresh_for=title_cache.RU_RETRY)
        self.assertFalse(any("aviev_title_refresh_queue" in q for q, _ in sql), sql)
        fresh_until = [p[-1] for q, p in sql if q.startswith("INSERT INTO aviev_title_pages")]  # последний параметр записи
        self.assertEqual(fresh_until, [NOW + title_cache.TTL_FRESH, NOW + title_cache.RU_RETRY])


class StalePages(Fresh):
    async def test_a_stale_page_is_served_from_the_cache_and_refreshed_once(self):
        calls = []

        async def fetch(mal_id):
            calls.append(mal_id)
            await asyncio.sleep(0.05)
        with patch.object(title_cache, "load_cached", return_value=page(NOW - timedelta(hours=1))), \
                patch.object(title_cache, "fetch_and_store", fetch):
            first = await title_pages.canonical_title("1535-death-note", req())
            second = await title_pages.canonical_title("1535-death-note", req())
            await self.settle()
        self.assertEqual((first.status_code, second.status_code), (200, 200))
        self.assertEqual(calls, [1535])

    async def test_a_fresh_page_is_not_refreshed(self):
        with patch.object(title_cache, "load_cached", return_value=page(NOW + timedelta(days=3))), \
                patch.object(title_cache, "refresh_later") as refresh:
            await title_pages.canonical_title("1535-death-note", req())
        refresh.assert_not_called()

    async def test_refreshes_are_limited_per_minute(self):
        async def fetch(mal_id):
            await asyncio.sleep(0.05)
        with patch.object(title_cache, "fetch_and_store", fetch):
            started = [title_cache.refresh_later(n) for n in range(1, title_cache.REFRESH_PER_MINUTE + 2)]
            await self.settle()
        self.assertEqual(started.count(True), title_cache.REFRESH_PER_MINUTE)
        self.assertFalse(started[-1])

    async def test_a_catalog_failure_keeps_the_old_page_and_tries_again_next_visit(self):
        async def down(mal_id):
            raise HTTPException(503, "Title catalog unavailable")
        with patch.object(title_cache, "fetch_and_store", down), \
                patch.object(title_cache, "store_title") as store, \
                self.assertLogs("asoplay.title_cache", "INFO") as logs:
            self.assertTrue(title_cache.refresh_later(1535))
            await self.settle()
            self.assertTrue(title_cache.refresh_later(1535))  # следующий заход пробует снова
            await self.settle()
        store.assert_not_called()
        self.assertTrue(any("kept as it was" in line for line in logs.output))


class CanonicalAddress(Fresh):
    async def test_a_missing_or_old_slug_moves_to_the_canonical_address_with_the_query(self):
        with patch.object(title_cache, "load_cached", return_value=page(NOW + timedelta(days=3))):
            got = [await title_pages.canonical_title(stub, req(query)) for stub, query in
                   (("1535-old-name", "ep=5&chat=0"), ("1535", "ep=5&chat=0"), ("1535-old-name", ""))]
        self.assertEqual([(r.status_code, r.headers["location"]) for r in got],
                         [(301, "/anime/1535-death-note/?ep=5&chat=0")] * 2 + [(301, "/anime/1535-death-note/")])


class OpenedInTheApp(Fresh):
    async def test_an_opened_title_without_a_fresh_record_is_loaded_within_its_share(self):
        hook, card = Mock(), (b'{"id": 1535}', "application/json", 200)
        with patch.object(catalog_routes, "title_opened", hook), patch.object(
                http_cache, "cached_fetch", AsyncMock(side_effect=[card, (b"{}", "application/json", 404)])):
            await catalog_routes.shiki_anime(1535)
            with self.assertRaises(HTTPException):
                await catalog_routes.shiki_anime(1536)
        hook.assert_called_once_with(1535)  # 404 — не открытие
        rows = {1: None, 2: page(NOW - timedelta(days=1)), 3: page(NOW + timedelta(days=3))}
        read = Mock(side_effect=rows.get)  # 4 и дальше — записи нет
        later = Mock(side_effect=lambda mal_id: mal_id != 4)  # 4: общий предел полон — доля не тратится
        title_cache._refreshing.add(5)  # уже грузится — база не читается
        with patch.object(title_cache, "load_cached", read), patch.object(title_cache, "refresh_later", later):
            for batch in ((1, 2, 3, 4, 5), range(6, 14), (14,)):  # 14: доля минуты выбрана — ни чтения, ни загрузки
                for mal_id in batch:
                    title_cache.opened(mal_id)
                await self.settle()
        self.assertEqual(sorted(c.args[0] for c in read.call_args_list), [1, 2, 3, 4, *range(6, 14)])
        self.assertEqual(sorted(c.args[0] for c in later.call_args_list), [1, 2, 4, *range(6, 14)])
        self.assertEqual(len(title_cache._opened_at), 10)
        title_cache._opened_at.clear()
        with patch.object(title_cache, "load_cached", return_value=page(NOW + timedelta(days=3))):
            for mal_id in range(20, 32):  # 12 открытий разом: проверок одновременно не больше 10
                title_cache.opened(mal_id)
            self.assertEqual(sorted(title_cache._checking), list(range(20, 30)))
            await self.settle()
        self.assertEqual((title_cache._checking, title_cache._opened_at), (set(), []))
        with patch.object(title_cache, "load_cached", side_effect=HTTPException(503)), \
                self.assertLogs("asoplay.title_cache", "INFO") as logs:
            title_cache.opened(15)
            await self.settle()
        self.assertEqual(logs.output,
                         ["INFO:asoplay.title_cache:Title page 15 not checked after an open: HTTPException"])


if __name__ == "__main__":
    unittest.main()
