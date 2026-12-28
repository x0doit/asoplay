"""
Чистый ASGI NullOriginCors (core/modules/player/cors.py) против прежнего слоя — функции на BaseHTTPMiddleware, её копия
здесь слово в слово: те же код ответа, заголовки (байты и порядок) и тело. Маленькое приложение: /player/proxy отдаёт
206 кусками с Content-Range и своим Vary, /player/cvh-api — JSON, /player/frame и /account/settings — свои ответы;
методы GET, HEAD и OPTIONS; Origin: null, чужой, сайта и без Origin; под слоем — CORSMiddleware с настройками сайта, в
том же порядке, что в core/core.py, и без него (так видно, что слой ставит сам). Плюс: lifespan (у uvicorn без path)
и websocket проходят слой нетронутыми — те же scope, receive и send; настоящее приложение держит NullOriginCors
внешним, BaseHTTPMiddleware в нём нет.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import unittest

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.middleware.base import BaseHTTPMiddleware

from core import core as main
from core.config import config
from core.modules.player import cors

PATHS = ("/player/proxy", "/player/cvh-api/v1/videos", "/player/frame", "/account/settings")
ORIGINS = (None, "null", "https://evil.test", config.ALLOWED_ORIGINS[0])


async def old_layer(request: Request, call_next):
    """Прежний слой (core/modules/player/cors.py до 12-02), слово в слово."""
    if (
        (request.url.path.startswith("/player/proxy") or request.url.path.startswith("/player/cvh-api"))
        and request.headers.get("origin") == "null"
    ):
        if request.method == "OPTIONS":
            return Response(headers={
                "Access-Control-Allow-Origin": "null",
                "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
                "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers", "*"),
                "Access-Control-Allow-Credentials": "true",
                "Access-Control-Max-Age": "600",
            })
        response = await call_next(request)
        response.headers["Access-Control-Allow-Origin"] = "null"
        response.headers["Access-Control-Allow-Credentials"] = "true"
        response.headers["Vary"] = "Origin"
        return response
    return await call_next(request)


def build(new: bool, site_cors: bool = True) -> FastAPI:
    """Приложение с маршрутами-заглушками, CORSMiddleware сайта (site_cors) и слоем Origin: null поверх — новым или
    прежним. Без CORSMiddleware видно, что слой ставит сам: Allow-Credentials CORSMiddleware сайта добавляет любому
    ответу с Origin и без него."""
    app = FastAPI()

    @app.api_route("/player/proxy", methods=["GET", "HEAD"])
    async def proxy():
        async def chunks():
            for i in range(4):
                yield bytes([65 + i]) * 65536
        return StreamingResponse(chunks(), status_code=206, media_type="video/mp4", headers={
            "Content-Range": "bytes 0-262143/1000000", "Accept-Ranges": "bytes", "Vary": "Accept-Encoding"})

    @app.get("/player/cvh-api/v1/videos")
    async def cvh():
        return JSONResponse({"ok": True})

    @app.get("/player/frame")
    async def frame():
        return Response("<html></html>", media_type="text/html")

    @app.get("/account/settings")
    async def settings():
        return JSONResponse({"user": None})

    if site_cors:
        app.add_middleware(CORSMiddleware, allow_origins=config.ALLOWED_ORIGINS, allow_methods=["*"],
                           allow_headers=["*"], allow_credentials=True)
    if new:
        app.add_middleware(cors.NullOriginCors)
    else:
        app.add_middleware(BaseHTTPMiddleware, dispatch=old_layer)
    return app


def call(app, method, path, origin):
    """(код, заголовки списком байтов по порядку, тело) ответа app."""
    headers = [(b"host", b"testserver")] + ([(b"origin", origin.encode())] if origin is not None else [])
    if method == "OPTIONS":
        headers += [(b"access-control-request-method", b"GET"), (b"access-control-request-headers", b"range, x-test")]
    elif path == "/player/proxy":
        headers.append((b"range", b"bytes=0-"))
    sent = []
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http",
             "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "", "headers": headers,
             "client": ("127.0.0.1", 1), "server": ("testserver", 80)}

    async def exchange():
        """Как у сервера: тело запроса — один раз, дальше receive ждёт и после конца ответа говорит «отключился»."""
        done, asked = asyncio.Event(), []

        async def receive():
            if not asked:
                asked.append(1)
                return {"type": "http.request", "body": b"", "more_body": False}
            await done.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            sent.append(message)
            if message["type"] == "http.response.body" and not message.get("more_body", False):
                done.set()
        await app(scope, receive, send)
    asyncio.run(exchange())
    start = next(m for m in sent if m["type"] == "http.response.start")
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return start["status"], [tuple(h) for h in start["headers"]], body


class SameBytes(unittest.TestCase):
    def test_the_asgi_layer_answers_byte_for_byte_like_the_old_one(self):
        null_player = 0
        for site_cors in (True, False):
            old, new = build(False, site_cors), build(True, site_cors)
            for path in PATHS:
                for method in ("GET", "HEAD", "OPTIONS"):
                    for origin in ORIGINS:
                        with self.subTest(f"site CORS {site_cors}: {method} {path} Origin {origin}"):
                            expected, got = call(old, method, path, origin), call(new, method, path, origin)
                            self.assertEqual(got, expected)
                            if origin == "null" and path.startswith(cors.PLAYER_PATHS):
                                null_player += 1
                                self.assertIn((b"access-control-allow-origin", b"null"), got[1])
                                self.assertIn((b"access-control-allow-credentials", b"true"), got[1])
        self.assertEqual(null_player, 12, "the null-origin player cases were all compared, with and without site CORS")
        new = build(True)
        status, headers, body = call(new, "GET", "/player/proxy", "null")
        self.assertEqual((status, len(body), headers.count((b"vary", b"Origin"))), (206, 4 * 65536, 1),
                         "the 206 body in full, its own Vary replaced in place")

    def test_lifespan_and_websocket_pass_the_layer_untouched(self):
        # lifespan у uvicorn без path: споткнись слой о него — старт без _startup (мост, источники, realtime)
        seen = []

        async def inner(scope, receive, send):
            seen.append((scope, receive, send))

        async def receive():
            return {"type": "lifespan.startup"}

        async def send(message):
            pass
        layer = cors.NullOriginCors(inner)
        lifespan = {"type": "lifespan", "asgi": {"version": "3.0"}, "state": {}}
        socket = {"type": "websocket", "asgi": {"version": "3.0"}, "path": "/player/proxy", "raw_path": b"/player/proxy",
                  "query_string": b"", "headers": [(b"origin", b"null")], "client": ("127.0.0.1", 1),
                  "server": ("testserver", 80), "subprotocols": []}
        for scope in (lifespan, socket):
            asyncio.run(layer(scope, receive, send))
        self.assertEqual([(s is scope, r is receive, w is send) for (s, r, w), scope in zip(seen, (lifespan, socket))],
                         [(True, True, True)] * 2, "the same scope, receive and send — nothing wrapped")

    def test_the_real_app_keeps_it_outermost_and_has_no_base_http_middleware(self):
        classes = [m.cls for m in main.app.user_middleware]
        self.assertIs(classes[0], cors.NullOriginCors)
        self.assertNotIn(BaseHTTPMiddleware, classes)


if __name__ == "__main__":
    unittest.main()
