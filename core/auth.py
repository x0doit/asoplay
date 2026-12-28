"""
Текущий пользователь и cookie сессии для маршрутов: зависимости FastAPI и Set-Cookie.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

HTTP-часть сессий AsoPlay. Сами сессии (создать, проверить, закрыть), имя cookie и состояние сессии по токену —
в core/functions/sessions.py: их зовут логика входа через соцсеть и живое соединение (realtime), а слой functions
ниже auth. Маршруты берут отсюда current_user_optional и current_user_required (Depends), вход и выход —
set_session_cookie и clear_session_cookie.
"""
from __future__ import annotations

from typing import Any

from fastapi import Cookie, Depends, HTTPException, Request, Response

from core.config import config
from core.functions import rate_limit
from core.functions.sessions import COOKIE_NAME, session_state


# ---------- FastAPI dependencies ----------
def current_user_optional(
    request: Request,
    token: str | None = Cookie(default=None, alias=COOKIE_NAME),
) -> dict[str, Any] | None:
    """Человек по cookie сессии или None: cookie нет, сессия закрыта, база недоступна или соцсеть не ответила, а
    прошлого ответа нет (тогда этот запрос — как от гостя, сессия остаётся)."""
    return session_state(token, rate_limit.client_ip(request), request.headers.get("user-agent") or "")[0]


def current_user_required(
    user: dict[str, Any] | None = Depends(current_user_optional),
) -> dict[str, Any]:
    """Человек по cookie сессии; нет — 401 «auth required»."""
    if not user:
        raise HTTPException(401, "auth required")
    return user


# ---------- cookie ----------
def set_session_cookie(resp: Response, token: str) -> None:
    """Поставить cookie сессии: HttpOnly, Secure и SameSite из настроек, срок — SESSION_TTL_DAYS, путь /."""
    resp.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=config.SESSION_TTL_DAYS * 86400,
        httponly=True,
        secure=config.COOKIE_SECURE,
        samesite=config.COOKIE_SAMESITE,
        path="/",
    )


def clear_session_cookie(resp: Response) -> None:
    """Снять cookie сессии — с теми же атрибутами, что ставит set_session_cookie: Secure, HttpOnly, SameSite, путь /."""
    resp.delete_cookie(COOKIE_NAME, path="/", secure=config.COOKIE_SECURE, httponly=True,
                       samesite=config.COOKIE_SAMESITE)
