"""
Хранилище картинок /proxy/img (core/classes/image_store.py) и его отдача (core/api/sections/images.py): файл
по ключу адреса в папке из двух знаков, запись заменой целиком, тип — по байтам и только растровый, смена типа убирает
старый файл, объём и предел; строка в базе раньше файла, файл — через fsync, пустой считается отсутствующим, строка
не записалась — файла нет, байты одному ответу без кеша; отдача — nginx по X-Accel-Redirect (кеш ставит nginx) или
сам файл, HEAD, кеш на год, ошибки без кеша; robots.txt пускает к /proxy/img, og:image — с нашего адреса. Без базы
и без сети.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.responses import FileResponse

from core.api.sections import images
from core.classes import image_proxy, image_store
from core.config import config
from core.modules import seo, title_render
from core.tests.as_events.lib import FakeConn
from core.tests.image_proxy.lib import MAL, PNG, ProxyCase, image, request

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 32
SIGNATURES = {"image/jpeg": JPEG, "image/png": PNG, "image/gif": b"GIF89a" + b"\x00" * 16,
              "image/webp": b"RIFF\x10\x00\x00\x00WEBPVP8 " + b"\x00" * 16,
              "image/avif": b"\x00\x00\x00\x1cftypavif" + b"\x00" * 16}


class Store(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="asoplay-store-"))
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.rows = []
        for item in (patch.object(config, "img_dir", lambda: self.dir), patch.object(image_store, "_total", 0),
                     patch.object(image_store, "_record", lambda *args: self.rows.append(args) or 0)):
            item.start()
            self.addCleanup(item.stop)

    def test_a_picture_lies_under_two_letters_of_its_key_with_the_type_of_its_bytes_and_no_temporary_file(self):
        for n, (content_type, body) in enumerate(SIGNATURES.items()):
            stored = image_store.put(f"{MAL}?{n}", body, mal_id=1, kind="poster")
            key = image_store.key_of(f"{MAL}?{n}")
            self.assertEqual(stored, (self.dir / key[:2] / f"{key}.{image_store.EXT[content_type]}", content_type, key,
                                      None))
            self.assertEqual(stored.path.read_bytes(), body)
            self.assertEqual(image_store.find(key), stored)
        self.assertEqual([p for p in self.dir.rglob("*.tmp")], [])
        self.assertEqual([row[2:] for row in self.rows], [(t, len(b), 1, "poster") for t, b in SIGNATURES.items()])

    def test_what_is_not_a_raster_picture_is_not_kept(self):
        for body in (b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>", b"<!doctype html>", b"", b"GIF8"):
            self.assertIsNone(image_store.put(MAL, body))
        self.assertEqual((list(self.dir.rglob("*")), self.rows), ([], []))
        self.assertIsNone(image_store.find(image_store.key_of(MAL)))

    def test_a_new_type_for_the_same_address_replaces_the_old_file_and_an_unknown_kind_is_other(self):
        first = image_store.put(MAL, JPEG)
        second = image_store.put(MAL, PNG, kind="wallpaper")
        self.assertFalse(first.path.exists())
        self.assertEqual(image_store.find(second.key), second)
        self.assertEqual(self.rows[-1][5], "other")

    def test_the_size_grows_by_each_write_and_going_over_the_limit_asks_for_cleanup(self):
        called = []
        with patch.object(image_store, "LIMIT", 100), patch.object(image_store, "over_limit", lambda: called.append(1)):
            image_store.put(MAL + "?1", JPEG)
            self.assertEqual((image_store.total(), called), (len(JPEG), []))
            image_store.put(MAL + "?2", PNG + b"\x00" * 100)
            self.assertEqual(called, [1])

    def test_the_row_comes_before_the_file_which_is_synced_and_an_empty_file_counts_as_missing(self):
        seen, synced = [], []
        real_fsync = image_store.os.fsync

        def record(key, *args):
            seen.append(image_store.find(key))  # строки ещё нет — файла тоже
            return 0
        with patch.object(image_store, "_record", record), \
                patch.object(image_store.os, "fsync", lambda fd: synced.append(fd) or real_fsync(fd)):
            stored = image_store.put(MAL, JPEG)
        self.assertEqual((seen, len(synced)), ([None], 1))
        stored.path.write_bytes(b"")  # оборванная запись
        self.assertIsNone(image_store.find(stored.key))

    def test_without_a_row_there_is_no_file_and_the_bytes_go_to_this_answer_only(self):
        with patch.object(image_store, "_record", lambda *args: None):
            stored = image_store.put(MAL, JPEG)
        self.assertEqual((stored.path, stored.content_type, stored.content), (None, "image/jpeg", JPEG))
        self.assertEqual(list(self.dir.rglob("*.*")), [])

    def test_an_unknown_size_is_counted_from_the_table_before_it_grows(self):
        conn = FakeConn(lambda sql, params: ([(12345,)], 1))
        with patch.object(image_store, "_total", None), patch.object(image_store, "connect", lambda: conn):
            image_store.put(MAL, JPEG)
            self.assertEqual(image_store.total(), 12345)  # SUM уже учёл и эту строку
        self.assertEqual(conn.statements("SELECT COALESCE(SUM(bytes), 0) FROM aviev_image_store"),
                         [("SELECT COALESCE(SUM(bytes), 0) FROM aviev_image_store", ())])


class Record(unittest.TestCase):
    def test_a_row_keeps_known_title_and_kind_and_returns_the_old_size(self):
        conn = FakeConn(lambda sql, params: ([(500,)], 1) if sql.startswith("SELECT bytes") else ([], 1))
        with patch.object(image_store, "connect", lambda: conn):
            self.assertEqual(image_store._record("k" * 64, MAL, "image/png", 70, None, "other"), 500)
        (sql, params), = conn.statements("INSERT INTO aviev_image_store")
        self.assertIn("mal_id = COALESCE(VALUES(mal_id), mal_id)", sql)
        self.assertIn("kind = IF(VALUES(kind) = 'other', kind, VALUES(kind))", sql)
        self.assertEqual(params[:6], ("k" * 64, MAL, "image/png", 70, None, "other"))
        self.assertEqual(conn.commits, 1)

    def test_a_database_failure_is_none_so_that_no_file_is_kept(self):
        def broken():
            raise ConnectionError("db down")
        with patch.object(image_store, "connect", broken), self.assertLogs("asoplay.images", "ERROR"):
            self.assertIsNone(image_store._record("k" * 64, MAL, "image/png", 70, 5, "poster"))


class Serve(ProxyCase):
    async def test_with_nginx_the_answer_is_an_empty_redirect_to_the_internal_location(self):
        self.direct.answers[MAL] = image
        with patch.object(config, "img_accel", lambda: True):
            resp = await images.proxy_img(request(), MAL)
        key = image_store.key_of(image_proxy.canonical(MAL))
        self.assertNotIsInstance(resp, FileResponse)
        self.assertEqual((resp.status_code, resp.body, resp.media_type), (200, b"", "image/png"))
        self.assertEqual(resp.headers["x-accel-redirect"], f"/_asoplay_img/{key[:2]}/{key}.png")
        self.assertNotIn("cache-control", resp.headers)  # кеш ставит nginx и только на удачный ответ

    async def test_without_nginx_the_app_sends_the_file_itself_and_the_route_answers_head(self):
        self.direct.answers[MAL] = image
        resp = await images.proxy_img(request(), MAL)
        self.assertIsInstance(resp, FileResponse)
        self.assertEqual(Path(resp.path).read_bytes(), PNG)
        route = next(r for r in images.router.routes if r.path == "/proxy/img")
        self.assertEqual(route.methods, {"GET", "HEAD"})

    async def test_a_picture_without_a_row_goes_to_this_answer_without_the_browser_cache(self):
        self.direct.answers[MAL] = image
        with patch.object(image_store, "_record", lambda *args: None):
            resp = await self.get()
        self.assertEqual((resp.status_code, resp.body, resp.headers["cache-control"]), (200, PNG, "no-store"))
        self.assertEqual(resp.headers["x-content-type-options"], "nosniff")
        self.assertEqual(list(self.cache.rglob("*.*")), [])

    async def test_errors_are_not_cached_and_a_non_raster_answer_is_502_with_nothing_kept(self):
        self.direct.answers[MAL] = lambda: image(b"<svg onload=alert(1)>", "image/png")
        failed = await self.get()
        self.assertEqual((failed.status_code, failed.headers["Cache-Control"]), (502, "no-store"))
        self.assertEqual(list(self.cache.rglob("*.*")), [])
        refused = await self.get("https://evil.test/a.png")
        self.assertEqual((refused.status_code, refused.headers["Cache-Control"]), (403, "no-store"))


class Crawlers(unittest.TestCase):
    def test_robots_lets_crawlers_take_images_but_keeps_the_rest_of_the_proxy_closed(self):
        lines = seo.robots().body.decode().splitlines()
        self.assertLess(lines.index("Allow: /proxy/img"), lines.index("Disallow: /proxy/"))

    def test_the_title_page_shows_its_poster_from_our_address_but_keeps_the_catalog_one_for_the_app(self):
        info = {"mal_id": 52991, "slug": "frieren", "title_ru": "Фрирен", "poster_url": MAL}
        page = title_render.render_title_page(info).body.decode()
        ours = f"{config.SITE_URL}/proxy/img?url=https%3A%2F%2Fcdn.myanimelist.net%2Fimages%2Fanime%2F1%2F1.jpg"
        self.assertIn(f'<meta property="og:image" content="{ours}">', page)
        self.assertIn('"poster_url": "https://cdn.myanimelist.net/images/anime/1/1.jpg"', page)


if __name__ == "__main__":
    unittest.main()
