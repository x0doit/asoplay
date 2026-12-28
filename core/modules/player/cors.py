"""
CORS для плееров в песочнице: их запросы идут с Origin: null — разрешено только /player/proxy и /player/cvh-api.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Промежуточный слой приложения — чистый ASGI (NullOriginCors): прежний BaseHTTPMiddleware стоил около 0,16 мс ЦП на
каждый запрос сайта и вёл тело ответа (куски видео прокси) через поток anyio. core/core.py регистрирует его сразу после
CORSMiddleware, поэтому он внешний: предзапрос с Origin: null на эти пути отвечает он сам. Учётные данные с Origin: null
получают только они — API аккаунта и входа документам с непрозрачным origin не открыты (core/tests/test_player_cors.py).
Заголовки — те же байты, что у прежнего слоя (core/tests/test_player_cors_asgi.py сверяет с ним): Allow-Origin,
Allow-Credentials и Vary ставятся так же, как ставил response.headers[...] — заменой на месте первого такого заголовка
или в конец.
"""
from __future__ import annotations

from fastapi.responses import Response
from starlette.datastructures import Headers, MutableHeaders

PLAYER_PATHS = ("/player/proxy", "/player/cvh-api")


class NullOriginCors:
    """CORS для плееров в песочнице. Proxied players run inside a sandbox without allow-same-origin: browser fetch/XHR
    requests from that frame use Origin: null. Keep this exception scoped to the player paths so account/auth APIs are
    not exposed to arbitrary opaque-origin documents."""

    def __init__(self, app):
        """app — следующий слой приложения."""
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        """Origin: null на путь плеера — предзапрос отвечает сам, у ответа маршрута — разрешение; иначе — дальше как есть."""
        if scope["type"] != "http" or not scope["path"].startswith(PLAYER_PATHS):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        if headers.get("origin") != "null":
            await self.app(scope, receive, send)
            return
        if scope["method"] == "OPTIONS":
            preflight = Response(headers={
                "Access-Control-Allow-Origin": "null",
                "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
                "Access-Control-Allow-Headers": headers.get("access-control-request-headers", "*"),
                "Access-Control-Allow-Credentials": "true",
                "Access-Control-Max-Age": "600",
            })
            await preflight(scope, receive, send)
            return

        async def send_allowed(message) -> None:
            """Начало ответа — с разрешением для null; тело (и куски видео) — как есть."""
            if message["type"] == "http.response.start":
                allowed = MutableHeaders(scope=message)
                allowed["Access-Control-Allow-Origin"] = "null"
                allowed["Access-Control-Allow-Credentials"] = "true"
                allowed["Vary"] = "Origin"
            await send(message)

        await self.app(scope, receive, send_allowed)
