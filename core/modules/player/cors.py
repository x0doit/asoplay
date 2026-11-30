"""
CORS для плееров в песочнице: их запросы идут с Origin: null — разрешено только /player/proxy и /player/cvh-api.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Промежуточный слой приложения. core/core.py регистрирует его сразу после CORSMiddleware, поэтому он внешний:
предзапрос с Origin: null на эти пути отвечает он сам. Учётные данные с Origin: null получают только они — API
аккаунта и входа документам с непрозрачным origin не открыты (core/tests/test_player_cors.py).
"""
from __future__ import annotations

from fastapi import Request
from fastapi.responses import Response


async def _player_proxy_null_origin_cors(request: Request, call_next):
    """CORS для плееров в песочнице: их запросы идут с Origin: null — разрешено только /player/proxy и
    /player/cvh-api."""
    # Proxied players run inside a sandbox without allow-same-origin. Browser
    # fetch/XHR requests from that frame therefore use Origin: null. Keep this
    # exception scoped to /player/proxy so account/auth APIs are not exposed to
    # arbitrary opaque-origin documents.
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
