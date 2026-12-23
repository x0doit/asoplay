"""
Сессии AsoPlay: создать, проверить, закрыть; cookie сессии и «текущий пользователь» для маршрутов.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Сессии лежат в aviev_sessions; токен — 64 hex-знака в cookie HttpOnly, JavaScript его не видит. Сессия, которой
не пользовались SESSION_TTL_DAYS, закрывается при первом обращении. Сам человек — из соцсети (GET /me токеном
сессии, core/functions/session_people.py): соцсеть сказала, что сессии больше нет, — она закрывается здесь же, а её
вкладки — через on_closed (его связывает core.py: realtime сам импортирует sessions). Соцсеть не ответила, а прошлого
ответа нет, — запрос идёт как от гостя, сессия остаётся. Модуль в functions, а не в core/auth.py: сессии нужны логике
входа через соцсеть (social_login) и живому соединению (realtime).
"""
from __future__ import annotations

import logging
import secrets
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from typing import Any, Callable, Iterable

from fastapi import Cookie, Depends, HTTPException, Request, Response

from core.classes import as_sessions
from core.classes.clock import utc_now
from core.classes.db import connect
from core.config import config
from core.functions import rate_limit, session_people

log = logging.getLogger("asoplay.as_login")

COOKIE_NAME = "aviev_session"
# Закрыть вкладки сессии (realtime.drop_session: сессия и причина — account_deleted или "") — связывает core.py
on_closed: Callable[[str, str], None] | None = None


# ---------- session storage ----------
def create_session(user_id: int, request: Request) -> str:
    """Новая сессия человека: случайный токен из 64 hex-знаков, строка в aviev_sessions с браузером и IP."""
    token = secrets.token_hex(32)  # 64 hex chars
    now = utc_now()
    ua = (request.headers.get("user-agent") or "")[:255]
    ip = rate_limit.client_ip(request)
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(
            """INSERT INTO `aviev_sessions`
                (`token`, `user_id`, `created_at`, `last_seen_at`, `user_agent`, `ip`, `revoked`)
                VALUES (%s, %s, %s, %s, %s, %s, 0)""",
            (token, user_id, now, now, ua, ip),
        )
        conn.commit()
    return token


def _owner(token: str) -> tuple[int, str, str] | None:
    """Чья сессия: (id человека, его адрес и браузер при входе) или None — сессии нет, она закрыта или истекла (тогда
    закрывается)."""
    cutoff = utc_now() - timedelta(days=config.SESSION_TTL_DAYS)
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT user_id, last_seen_at, revoked, ip, user_agent FROM `aviev_sessions` WHERE `token` = %s "
                    "LIMIT 1", (token,))
        row = cur.fetchone()
        if not row or row[2]:
            return None
        if row[1] and row[1] < cutoff:
            cur.execute("UPDATE `aviev_sessions` SET `revoked` = 1 WHERE `token` = %s", (token,))
            conn.commit()
            return None
        cur.execute("UPDATE `aviev_sessions` SET `last_seen_at` = %s WHERE `token` = %s", (utc_now(), token))
        conn.commit()
        return int(row[0]), str(row[3] or ""), str(row[4] or "")


def touch_session(token: str, user_ip: str = "", user_agent: str = "", *, force: bool = False) -> dict[str, Any] | None:
    """Человек по токену сессии или None: сессии нет, она закрыта или истекла, или соцсеть сказала, что её больше нет
    (тогда она закрывается здесь же, бан и удаление аккаунта — все сессии человека). Соцсеть не ответила, а прошлого
    ответа нет, — session_people.Unavailable. Без адреса и браузера (фон: сверка, profile_info, /ws) соцсети идут те,
    что были при входе: её лимиты считают человека, а не сервер AsoPlay. force — только свежий ответ соцсети
    (profile_info)."""
    if not token or len(token) != 64:
        return None
    owner = _owner(token)
    if owner is None:
        return None
    user_id, row_ip, row_agent = owner
    try:
        return session_people.get(token, user_id, user_ip or row_ip, user_agent or row_agent, force=force)
    except session_people.Gone as gone:
        everywhere = gone.banned or gone.deleted  # бан и удаление аккаунта — все сессии человека, иначе только эта
        log.info("Anime Social says the session of %s is over%s: closing it", user_id,
                 " (banned)" if gone.banned else " (account deleted)" if gone.deleted else "")
        closed = revoke_user_sessions(user_id, log_out=gone.deleted) if everywhere else [token]
        if not everywhere:
            revoke_session(token)
        for session in closed:
            if on_closed is not None:
                on_closed(session, "account_deleted" if gone.deleted else "")
        return None


def is_closed(token: str, *, force: bool = False) -> bool:
    """Сверка вкладок: закрыта ли сессия; force — только свежий /me. Соцсеть или база не ответили — «нет»: сбой не
    делает людей гостями."""
    try:
        return touch_session(token, force=force) is None
    except Exception:  # noqa: BLE001
        return False


def closed_among(tokens: list[str], *, force: bool = False) -> list[str]:
    """Сверка вкладок после снимка соцсети или по client_session_ended: какие из сессий закрыты. Память моложе 10
    минут — только строка сессии в базе; устаревшая или force — ещё и /me, до 4 сессий одновременно."""
    with ThreadPoolExecutor(max_workers=4, thread_name_prefix="session-check") as pool:
        return [token for token, closed in zip(tokens, pool.map(lambda t: is_closed(t, force=force), tokens)) if closed]


def refresh_person(user_id: int, live: Iterable[str]) -> dict[str, Any] | None:
    """Событие profile_info: память его сессий — устаревшая, человек заново из GET /me одной из его живых сессий
    (только свежий ответ, после запроса, который уже в пути), ответ — и в другие его сессии. None — ни одна не
    ответила: прежняя память остаётся ответом до следующего вопроса."""
    cached = session_people.expire_user(user_id)
    for token in live:
        try:
            found = touch_session(token, force=True)
        except Exception:  # noqa: BLE001 — соцсеть или база не ответили: попробовать другую сессию
            continue
        if found is not None and found["id"] == user_id:
            for other in [s for s in cached if s != token]:
                session_people.put(other, found)
            return found
    return None


def revoke_session(token: str) -> None:
    """Закрыть сессию по токену; пустой токен — ничего."""
    if not token:
        return
    session_people.forget(token)
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(
            "UPDATE `aviev_sessions` SET `revoked` = 1 WHERE `token` = %s",
            (token,),
        )
        conn.commit()


def revoke_user_sessions(user_id: int, *, log_out: bool = False) -> list[str]:
    """Страницу заблокировали в Anime Social или человек сам удалил аккаунт: все сессии человека в AsoPlay и их связи
    с соцсетью — закрыть. log_out — сначала выйти из каждой его сессии и в соцсети (POST /auth/logout, clients.md §4):
    удалённый, вошедший формой почты, держит там живые сессии — после восстановления они остались бы без хозяина; при
    событии account_deleted соцсеть снимает их сама. Ответ — закрытые сессии."""
    session_people.forget_user(user_id)
    if log_out:
        with connect() as conn:
            cur = conn.cursor()
            cur.execute("SELECT `token` FROM `aviev_sessions` WHERE `user_id` = %s AND `revoked` = 0", (user_id,))
            live = [str(row[0]) for row in cur.fetchall()]
        for session in live:
            as_sessions.end_session(session)  # сбой соцсети или базы закрытие не держит
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT `token` FROM `aviev_sessions` WHERE `user_id` = %s AND `revoked` = 0", (user_id,))
        closed = [str(row[0]) for row in cur.fetchall()]
        cur.execute("UPDATE `aviev_sessions` SET `revoked` = 1 WHERE `user_id` = %s", (user_id,))
        cur.execute("DELETE FROM `aviev_as_sessions` WHERE `user_id` = %s", (user_id,))
        conn.commit()
    return closed


# ---------- FastAPI dependencies ----------
def current_user_optional(
    request: Request,
    token: str | None = Cookie(default=None, alias=COOKIE_NAME),
) -> dict[str, Any] | None:
    """Человек по cookie сессии или None: cookie нет, сессия закрыта, база недоступна или соцсеть не ответила, а
    прошлого ответа нет (тогда этот запрос — как от гостя, сессия остаётся)."""
    return session_state(token, rate_limit.client_ip(request), request.headers.get("user-agent") or "")[0]


def session_state(token: str | None, user_ip: str = "", user_agent: str = "") -> tuple[dict[str, Any] | None, bool]:
    """Человек по токену сессии и «не знаем»: (человек, False) — вошёл; (None, False) — cookie нет, сессия закрыта или
    истекла; (None, True) — проверить сейчас нельзя: база недоступна или соцсеть не ответила, а памяти нет. Сессия при
    этом остаётся: это не «гость», и вкладка не должна считать это выходом (/auth/me — unavailable, /ws — 1013)."""
    if not token:
        return None, False
    try:
        return touch_session(token, user_ip, user_agent), False
    except (HTTPException, session_people.Unavailable):
        return None, True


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
