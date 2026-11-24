"""
Ответы об ошибках: админ-API и запросы соцсети — в обёртке API v2 и по-русски, остальным — как обычно у FastAPI.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Регистрирует их core/core.py (register) на месте, где раньше висели декораторы, в прежнем порядке: AdminError, ошибка
тела или параметров, HTTP-ошибка, непойманное исключение.
"""
from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import PlainTextResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from core.admin import auth as admin_auth


async def _validation_error(request: Request, exc: RequestValidationError):
    """Ошибка тела или параметров: админ-API и запросы соцсети — в обёртке API v2 и по-русски, остальным — как у
    FastAPI."""
    if request.url.path.startswith(("/api/admin/", "/api/social/")):
        field = ".".join(str(part) for part in (exc.errors() or [{}])[0].get("loc", ()) if part != "body")
        message = f"Неверное поле: {field}" if field else "Неверное тело запроса"
        return admin_auth.error_response(request, admin_auth.AdminError(422, "validation_failed", message))
    return await request_validation_exception_handler(request, exc)


async def _http_error(request: Request, exc: StarletteHTTPException):
    """HTTP-ошибка: админ-API — в обёртке API v2 и по-русски, остальным — как у FastAPI."""
    if request.url.path.startswith("/api/admin/"):
        code, message = {404: ("not_found", "Нет такого метода"),
                         405: ("method_not_allowed", "Метод не поддерживается")}.get(exc.status_code, ("error", "Ошибка AsoPlay"))
        return admin_auth.error_response(request, admin_auth.AdminError(exc.status_code, code, message))
    return await http_exception_handler(request, exc)


async def _server_error(request: Request, exc: Exception):
    """Непойманное исключение: админ-API — внутренняя ошибка в обёртке, остальным — 500 текстом."""
    # Сам сбой всё равно попадёт в журнал сервера: обработчик только отвечает
    if request.url.path.startswith("/api/admin/"):
        return admin_auth.error_response(request, admin_auth.AdminError(500, "internal_error", "Внутренняя ошибка AsoPlay"))
    return PlainTextResponse("Internal Server Error", status_code=500)


def register(app: FastAPI) -> None:
    """Обработчики ошибок на app: AdminError — обёрткой админ-API, затем ошибки тела, HTTP и непойманные."""
    app.add_exception_handler(admin_auth.AdminError, admin_auth.error_response)
    app.add_exception_handler(RequestValidationError, _validation_error)
    app.add_exception_handler(StarletteHTTPException, _http_error)
    app.add_exception_handler(Exception, _server_error)
