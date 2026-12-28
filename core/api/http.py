"""
Ответы об ошибках: админ-API и запросы соцсети — в обёртке API v2 и по-русски, запрос страницы браузером — тёмные
страницы ошибок, остальным — как обычно у FastAPI.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Регистрирует их core/core.py (register) на месте, где раньше висели декораторы, в прежнем порядке: AdminError, ошибка
тела или параметров, HTTP-ошибка, непойманное исключение.

Запрос страницы — GET с text/html в Accept, путь не /api/…. На неизвестный адрес (404 поднял сам роутер: маршрут не
нашёлся) он получает оболочку «Страница не найдена», на непойманный сбой — тёмную страницу 500 без подробностей
(core/modules/error_pages.py); обе собираются в потоке: сверка темы и чтение страницы 500 — с диска. HEAD, fetch,
/api/… и собственные 404 маршрутов — как раньше. Ответ на неизвестный адрес несёт Vary: Accept и в JSON: тот же
адрес браузеру — страница, и кеш не должен отдать одно вместо другого.
"""
from __future__ import annotations

import asyncio

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import PlainTextResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from core.admin import auth as admin_auth
from core.modules import error_pages


def _page_request(request: Request) -> bool:
    """Запрос страницы браузером: GET с text/html в Accept, путь не /api/…."""
    return (request.method == "GET" and "text/html" in request.headers.get("accept", "").lower()
            and not request.url.path.startswith("/api/"))


def _unknown_address(request: Request, exc: StarletteHTTPException) -> bool:
    """404 поднял сам роутер: маршрут не нашёлся — в scope нет endpoint (у найденного маршрута, папки темы и
    включённого роутера он есть, и их собственные 404 сюда не попадают); /api/… — не в счёт."""
    return exc.status_code == 404 and "endpoint" not in request.scope and not request.url.path.startswith("/api/")


async def _validation_error(request: Request, exc: RequestValidationError):
    """Ошибка тела или параметров: админ-API и запросы соцсети — в обёртке API v2 и по-русски, остальным — как у
    FastAPI."""
    if request.url.path.startswith(("/api/admin/", "/api/social/")):
        field = ".".join(str(part) for part in (exc.errors() or [{}])[0].get("loc", ()) if part != "body")
        message = f"Неверное поле: {field}" if field else "Неверное тело запроса"
        return admin_auth.error_response(request, admin_auth.AdminError(422, "validation_failed", message))
    return await request_validation_exception_handler(request, exc)


async def _http_error(request: Request, exc: StarletteHTTPException):
    """HTTP-ошибка: админ-API — в обёртке API v2 и по-русски; неизвестный адрес — запросу страницы оболочка
    «Страница не найдена», остальным прежний JSON, у обоих Vary: Accept; прочее — как у FastAPI."""
    if request.url.path.startswith("/api/admin/"):
        code, message = {404: ("not_found", "Нет такого метода"),
                         405: ("method_not_allowed", "Метод не поддерживается")}.get(exc.status_code, ("error", "Ошибка AsoPlay"))
        return admin_auth.error_response(request, admin_auth.AdminError(exc.status_code, code, message))
    if _unknown_address(request, exc):
        response = await asyncio.to_thread(error_pages.not_found) if _page_request(request) else None
        if response is None:
            response = await http_exception_handler(request, exc)
        response.headers["Vary"] = "Accept"
        return response
    return await http_exception_handler(request, exc)


async def _server_error(request: Request, exc: Exception):
    """Непойманное исключение: админ-API — внутренняя ошибка в обёртке, запросу страницы — тёмная страница 500,
    остальным — 500 текстом."""
    # Сам сбой всё равно попадёт в журнал сервера: обработчик только отвечает
    if request.url.path.startswith("/api/admin/"):
        return admin_auth.error_response(request, admin_auth.AdminError(500, "internal_error", "Внутренняя ошибка AsoPlay"))
    if _page_request(request):
        return await asyncio.to_thread(error_pages.server_error)
    return PlainTextResponse("Internal Server Error", status_code=500)


def register(app: FastAPI) -> None:
    """Обработчики ошибок на app: AdminError — обёрткой админ-API, затем ошибки тела, HTTP и непойманные."""
    app.add_exception_handler(admin_auth.AdminError, admin_auth.error_response)
    app.add_exception_handler(RequestValidationError, _validation_error)
    app.add_exception_handler(StarletteHTTPException, _http_error)
    app.add_exception_handler(Exception, _server_error)
