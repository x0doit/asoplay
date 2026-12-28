"""
Маршруты темы EDDAS (core/static.py): файл отдаётся из памяти, immutable — только если ?v= равен версии тех байтов, что
уходят; ETag — та же версия, 304 — с тем же Cache-Control; набор по своему ключу — на год, по чужому — текущий без
кеша; оболочка, манифест темы, проверки и плеер темы не отдаются, прежних адресов нет, обход папки сырым путём — 404.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Байты и версия — на маленьком приложении с папкой js темы во временной папке (байты помнятся на theme.FRESH_FOR,
часы кеша — static._clock; сам кеш — core/tests/test_theme_static_cache.py); остальное — на настоящей теме через
приложение целиком.
"""
import asyncio
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core import core as main
from core import static
from core.functions import theme

IMMUTABLE = "public, max-age=31536000, immutable"


def raw_status(path: str) -> int:
    """Код ответа приложения на сырой путь — без нормализации клиента (httpx убрал бы «..» до отправки)."""
    sent = []

    async def receive():
        """Тело запроса — пустое."""
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        """Сообщения ответа — в список."""
        sent.append(message)
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET", "scheme": "http",
             "path": path, "raw_path": path.encode("utf-8", "surrogateescape"), "query_string": b"", "root_path": "",
             "headers": [(b"host", b"testserver")], "client": ("127.0.0.1", 1), "server": ("testserver", 80)}
    asyncio.run(main.app(scope, receive, send))
    return next(m["status"] for m in sent if m["type"] == "http.response.start")


class ServedBytes(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, True)
        (self.dir / "js").mkdir()
        self.file = self.dir / "js" / "a.js"
        self.file.write_bytes(b"export const a = 'red';\n")
        self.now = [1000.0]
        clock = patch.object(static, "_clock", lambda: self.now[0])  # часы кеша путей и байтов
        clock.start()
        self.addCleanup(clock.stop)
        with patch.object(theme, "THEME", self.dir):
            app = FastAPI()
            app.mount("/design/EDDAS/js", static._Resources("js"))
        self.client = TestClient(app)

    def test_immutable_follows_the_bytes_sent_not_the_file_stamp(self):
        old = theme.digest(self.file.read_bytes())
        first = self.client.get(f"/design/EDDAS/js/a.js?v={old}")  # запомнить по метке было бы можно уже здесь
        self.assertEqual(first.headers["cache-control"], IMMUTABLE)
        st = self.file.stat()
        self.file.write_bytes(b"export const a = 'blu';\n")  # тот же размер
        os.utime(self.file, ns=(st.st_atime_ns, st.st_mtime_ns))  # и то же время изменения
        # Пока байты моложе FRESH_FOR, прежний ?v= получает прежние байты: их версия и есть он, immutable им верен
        held = self.client.get(f"/design/EDDAS/js/a.js?v={old}")
        self.assertEqual((held.content, held.headers["cache-control"]), (b"export const a = 'red';\n", IMMUTABLE))
        # Новый ?v= (оболочка уже пересобрана) — файл сверяется сразу, не дожидаясь конца окна: новые байты, immutable
        new = theme.digest(b"export const a = 'blu';\n")
        fresh = self.client.get(f"/design/EDDAS/js/a.js?v={new}")
        self.assertEqual((fresh.content, fresh.headers["cache-control"], fresh.headers["etag"]),
                         (b"export const a = 'blu';\n", IMMUTABLE, f'"{new}"'))
        self.assertTrue(fresh.headers["content-type"].startswith("text/javascript"))
        # Теперь прежний ?v= — чужой: новые байты и no-cache
        stale = self.client.get(f"/design/EDDAS/js/a.js?v={old}")
        self.assertEqual((stale.content, stale.headers["cache-control"]), (b"export const a = 'blu';\n", "no-cache"))

    def test_a_304_keeps_the_cache_control_of_its_200(self):
        current = theme.digest(self.file.read_bytes())
        plain = "/design/EDDAS/js/a.js"
        for address, cache in ((f"{plain}?v={current}", IMMUTABLE), (plain, "no-cache")):
            with self.subTest(address=address):
                again = self.client.get(address, headers={"If-None-Match": f'"{current}"'})
                self.assertEqual((again.status_code, again.headers.get("cache-control"), again.headers.get("etag")),
                                 (304, cache, f'"{current}"'))
        other = self.client.get("/design/EDDAS/js/a.js", headers={"If-None-Match": '"000000000000"'})
        self.assertEqual(other.status_code, 200)


class ThemeRoutes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(main.app)

    def test_the_real_shell_has_no_placeholders_left(self):
        shell = theme.shell()
        self.assertNotRegex(shell, r"\{(asset|modules|file):")
        self.assertIn('<script type="importmap">', shell)
        self.assertIn(f'<script src="{theme.file_url("js/app.js")}" type="module">', shell)

    def test_a_right_version_is_cached_for_a_year_and_any_other_is_not(self):
        url = theme.file_url("js/shared/site.js")
        plain = url.split("?")[0]
        for address, cache in ((url, IMMUTABLE), (plain, "no-cache"), (plain + "?v=0", "no-cache")):
            with self.subTest(address=address):
                resp = self.client.get(address)
                self.assertEqual((resp.status_code, resp.headers["cache-control"]), (200, cache))
        font = self.client.get(theme.file_url("fonts/onest/onest-latin-wght-normal.woff2"))
        self.assertEqual((font.headers["content-type"], font.headers["cache-control"]), ("font/woff2", IMMUTABLE))

    def test_the_bundle_by_its_key_and_by_a_stale_one(self):
        key, body = theme.css_bundle("site")
        current = self.client.get(f"/design/EDDAS/bundles/site.{key}.css")
        stale = self.client.get("/design/EDDAS/bundles/site.000000000000.css")
        self.assertEqual((current.status_code, current.headers["cache-control"], current.text), (200, IMMUTABLE, body))
        self.assertEqual((stale.status_code, stale.headers["cache-control"], stale.text), (200, "no-cache", body))
        for missing in ("/design/EDDAS/bundles/nosuch.0.css", f"/design/EDDAS/bundles/site.{key}.js"):
            self.assertEqual(self.client.get(missing).status_code, 404, missing)

    def test_the_theme_texts_and_the_old_addresses_are_not_served(self):
        for path in ("/design/EDDAS/index.html", "/design/EDDAS/assets.json", "/design/EDDAS/manifest.webmanifest",
                     "/design/EDDAS/tests/resume.test.cjs", "/design/EDDAS/player/shield.js",
                     "/app.js", "/styles.css", "/js/account.js", "/assets/logo.png", "/index.html"):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 404)

    def test_a_raw_path_out_of_a_theme_folder_is_refused(self):
        for path in ("/design/EDDAS/js/../index.html", "/design/EDDAS/css/../tests/resume.test.cjs",
                     "/design/EDDAS/js/..\\index.html", "/design/EDDAS/js/../../../core/config/db.php",
                     "/design/EDDAS/js/shared/site.js\x00.png"):
            with self.subTest(path=path):
                self.assertEqual(raw_status(path), 404)
        self.assertEqual(raw_status("/design/EDDAS/js/shared/site.js"), 200)  # тот же вызов на свой файл — 200


if __name__ == "__main__":
    unittest.main()
