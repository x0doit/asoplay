"""
Кеш файлов темы (core/static.py, _Resources): итог поиска пути и байты с версией помнятся на theme.FRESH_FOR секунд
(часы — static._clock), промахи не помнятся. Путь по-прежнему проверяет StaticFiles.lookup_path: выход за папку в любом
написании, как его отдаёт сервер (uvicorn раскрывает %2e и %2f в path до приложения), — 404, и в кеш он не попадает.
Переписанный файл — новые байты не позже чем через FRESH_FOR (и при тех же времени изменения и размере), удалённый —
404 не позже чем через FRESH_FOR; файл, появившийся после 404, — сразу; ?v=, не равный версии из кеша (новый адрес из
пересобранной оболочки), — новые байты и immutable сразу, а совпавший ?v= снова идёт из кеша. Порядок маршрутов приложения: папки темы и наборы — до первого маршрута API, оболочка —
после всех маршрутов API.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI

from core import core as main
from core import static
from core.functions import theme


def call(app, raw, path=None):
    """(код, тело) ответа app: raw — путь на проводе, path — каким его отдал сервер (по умолчанию тот же)."""
    return asgi(app, raw, path)[:2]


def asgi(app, raw, path=None, query=""):
    """(код, тело, заголовки) ответа app на сырой путь со строкой запроса query."""
    sent = []

    async def receive():
        """Тело запроса — пустое."""
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        """Сообщения ответа — в список."""
        sent.append(message)
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET", "scheme": "http",
             "path": path or raw, "raw_path": raw.encode("utf-8", "surrogateescape"), "query_string": query.encode(),
             "root_path": "", "headers": [(b"host", b"testserver")], "client": ("127.0.0.1", 1),
             "server": ("testserver", 80)}
    asyncio.run(app(scope, receive, send))
    start = next(m for m in sent if m["type"] == "http.response.start")
    headers = {k.decode("latin-1"): v.decode("latin-1") for k, v in start.get("headers", [])}
    return start["status"], b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body"), headers


class Cache(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, True)
        (self.dir / "js").mkdir()
        (self.dir / "secret.txt").write_bytes(b"outside the folder")
        self.file = self.dir / "js" / "a.js"
        self.file.write_bytes(b"export const a = 1;\n")
        self.now = [1000.0]
        for item in (patch.object(theme, "THEME", self.dir), patch.object(static, "_clock", lambda: self.now[0])):
            item.start()
            self.addCleanup(item.stop)
        self.res = static._Resources("js")
        self.app = FastAPI()
        self.app.mount("/design/EDDAS/js", self.res)
        self.looked = []
        original = self.res.lookup_path
        self.res.lookup_path = lambda path: (self.looked.append(path), original(path))[1]

    def test_a_found_file_goes_without_a_lookup_inside_the_window_and_with_one_after_it(self):
        self.assertEqual(call(self.app, "/design/EDDAS/js/a.js"), (200, b"export const a = 1;\n"))
        self.now[0] += theme.FRESH_FOR - 0.1
        self.assertEqual(call(self.app, "/design/EDDAS/js/a.js")[0], 200)
        self.assertEqual(len(self.looked), 1, "inside FRESH_FOR: no lookup, no thread")
        self.now[0] += 0.1
        call(self.app, "/design/EDDAS/js/a.js")
        self.assertEqual(len(self.looked), 2)

    def test_a_rewritten_file_is_new_after_the_window_and_a_deleted_one_is_404(self):
        call(self.app, "/design/EDDAS/js/a.js")
        self.file.write_bytes(b"export const a = 22;\n")
        self.now[0] += 0.5
        self.assertEqual(call(self.app, "/design/EDDAS/js/a.js")[1], b"export const a = 1;\n", "inside the window")
        self.now[0] += theme.FRESH_FOR
        self.assertEqual(call(self.app, "/design/EDDAS/js/a.js")[1], b"export const a = 22;\n")
        self.file.unlink()
        self.now[0] += theme.FRESH_FOR
        self.assertEqual(call(self.app, "/design/EDDAS/js/a.js")[0], 404)

    def test_a_new_version_right_after_a_change_gets_the_new_bytes_and_immutable_at_once(self):
        old = theme.digest(b"export const a = 1;\n")
        self.assertEqual(asgi(self.app, "/design/EDDAS/js/a.js", query=f"v={old}")[2]["cache-control"], static.IMMUTABLE)
        self.file.write_bytes(b"export const a = 22;\n")
        new = theme.digest(b"export const a = 22;\n")
        status, body, headers = asgi(self.app, "/design/EDDAS/js/a.js", query=f"v={new}")  # окно не кончилось
        self.assertEqual((status, body, headers["cache-control"], headers["etag"]),
                         (200, b"export const a = 22;\n", static.IMMUTABLE, f'"{new}"'))
        self.assertEqual(asgi(self.app, "/design/EDDAS/js/a.js", query=f"v={new}")[1], b"export const a = 22;\n")
        self.assertEqual(len(self.looked), 2, "the matching version again goes from the cache")

    def test_without_a_version_a_same_stamp_rewrite_is_new_after_the_window(self):
        call(self.app, "/design/EDDAS/js/a.js")
        st = self.file.stat()
        self.file.write_bytes(b"export const a = 7;\n")  # тот же размер
        os.utime(self.file, ns=(st.st_atime_ns, st.st_mtime_ns))  # и то же время изменения
        self.assertEqual(call(self.app, "/design/EDDAS/js/a.js")[1], b"export const a = 1;\n", "inside the window")
        self.now[0] += theme.FRESH_FOR
        self.assertEqual(call(self.app, "/design/EDDAS/js/a.js")[1], b"export const a = 7;\n")

    def test_a_miss_is_not_remembered(self):
        self.assertEqual(call(self.app, "/design/EDDAS/js/b.js")[0], 404)
        (self.dir / "js" / "b.js").write_bytes(b"export const b = 2;\n")
        self.assertEqual(call(self.app, "/design/EDDAS/js/b.js"), (200, b"export const b = 2;\n"), "at once, no window")

    def test_a_way_out_of_the_folder_is_404_in_any_spelling_and_never_remembered(self):
        outside = str(self.dir / "secret.txt").replace("\\", "/")
        for raw, path in (("/design/EDDAS/js/../secret.txt", None),
                          ("/design/EDDAS/js/%2e%2e/secret.txt", "/design/EDDAS/js/../secret.txt"),
                          ("/design/EDDAS/js/..%2fsecret.txt", "/design/EDDAS/js/../secret.txt"),
                          ("/design/EDDAS/js//secret.txt", None), ("/design/EDDAS/js/..\\secret.txt", None),
                          ("/design/EDDAS/js/" + outside.lstrip("/"), None), ("/design/EDDAS/js//" + outside.lstrip("/"), None),
                          ("/design/EDDAS/js/a.js\x00.png", None)):
            for _ in range(2):  # и второй раз — не из кеша
                with self.subTest(raw=raw):
                    status, body = call(self.app, raw, path)
                    self.assertEqual(status, 404)
                    self.assertNotIn(b"outside the folder", body)
        self.assertEqual(self.res._found, {}, "a refused path is never remembered")
        self.assertEqual(call(self.app, "/design/EDDAS/js/a.js")[0], 200)
        self.assertEqual(len(self.res._found), 1)


class Order(unittest.TestCase):
    def test_theme_folders_come_before_the_api_and_the_shell_after_it(self):
        # Подключённые роутеры API FastAPI 0.162 держит целыми (у них effective_route_contexts, своего пути нет)
        routes = main.app.routes
        paths = [getattr(route, "path", None) or "" for route in routes]
        api = [i for i, route in enumerate(routes) if hasattr(route, "effective_route_contexts")]
        theme_at = [i for i, p in enumerate(paths) if p.startswith(theme.URL)]
        self.assertGreater(len(api), 10, "the API routers are found")
        self.assertEqual(len(theme_at), len(theme.RESOURCES) + 1, "four folders and the bundles")
        self.assertLess(max(theme_at), min(api))
        self.assertLess(paths.index("/manifest.webmanifest"), min(api))
        self.assertGreater(paths.index("/"), max(api), "the shell after every API router")


if __name__ == "__main__":
    unittest.main()
