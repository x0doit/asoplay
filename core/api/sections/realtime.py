"""
Живое соединение браузера с AsoPlay — WebSocket /ws — вместо опроса сервера по таймеру.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

  браузер → сервер  {"type": "visible", "value": true}                  вкладка на экране / в фоне
                    {"type": "watching", "mal_id": 52991, "title": "…"}  плеер заиграл; mal_id null — перестал
                    {"type": "ping"}                                     → {"type": "pong"}
  сервер → браузер  {"type": "hello", "user_id": 17 | null, "status": {...}}   сразу после подключения
                    {"type": "status", "status": {...}}                 источник остыл или вернулся, решения панели
                    {"type": "presence", "user": {...}, "on_asoplay": true, "watching": {...} | null}
                    {"type": "social_presence", "user_id": 17, "online_where": "site", "last_seen": …}  друг в соцсети
                    {"type": "friendship", "user_id": 17, "status": "friends"}   изменилась дружба
                    {"type": "friend_deleted", "user_id": 17}           друг сам удалил аккаунт: «Профиль удалён»
                    {"type": "friend_lists", "user_id": 17, "items": [{"mal_id": 52991, "status": "watching"}]}
                                                                        списки друга сменились; скрыл — "hidden": true
                    {"type": "me", "user": {...}}                       имя, адрес страницы или аватар — в соцсети
                    {"type": "settings", "settings" | "privacy": {...}}  свои настройки или приватность после записи
                    {"type": "counters", "messages": 2, "notifications": 5, "friend_requests": 1}   колокольчик;
                    {"type": "counters"} — чисел нет (как до первого кадра)

Вход закрыт (выход, бан, удаление аккаунта, сверка сессий) — сервер закрывает соединение кодом 4001; человек сам
удалил аккаунт — с причиной account_deleted: вкладка пишет «Аккаунт удалён». Вкладка, пропустившая 4001, узнаёт
конец входа по hello с user_id null.

Подключаться можно только со страниц самого AsoPlay (заголовок Origin): иначе чужой сайт по cookie человека
слушал бы, кто из его друзей где. Обрыв соединения и «вышел» сервер замечает по ping-кадрам WebSocket (uvicorn,
раз в 25 секунд) — других регулярных запросов нет. Хаб — core/functions/realtime.py, через модуль.
"""
from __future__ import annotations

import asyncio
import logging
from urllib.parse import urlsplit

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from core.functions import rate_limit, realtime, sessions, social_counters

log = logging.getLogger("asoplay.realtime")

router = APIRouter()

# Задаёт core/core.py: адреса страниц, которым тоже можно подключаться (фронтенд для разработки на другом порту)
extra_origins: set[str] = set()


def _origin_ok(ws: WebSocket) -> bool:
    """Страница того же адреса, что и сервер (заголовок Host проходит nginx как есть), или адрес из
    AV_ALLOWED_ORIGINS — фронтенд для разработки на другом порту."""
    origin = (ws.headers.get("origin") or "").strip()
    if not origin:
        return False
    parts = urlsplit(origin)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return False
    host = (ws.headers.get("host") or "").strip().lower()
    return parts.netloc.lower() == host or origin.rstrip("/") in extra_origins


@router.websocket("/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    """Живое соединение вкладки: проверка Origin, вход по cookie сессии, лимиты вкладок, hello, затем кадры
    до закрытия."""
    if not _origin_ok(ws):
        await ws.close(code=1008)
        return
    ip = rate_limit.client_ip(ws)
    session = ws.cookies.get(sessions.COOKIE_NAME) or ""
    agent = ws.headers.get("user-agent") or ""
    try:
        user = await asyncio.to_thread(realtime.session_user, session, ip, agent) if session else None
    except realtime.SessionUnknown:
        await ws.close(code=1013)  # сессию сейчас не проверить: не гость — вкладка подключится позже, вход её цел
        return
    if not realtime.hub.has_room(user, ip):
        await ws.close(code=1013)
        return
    await ws.accept()
    conn = realtime.hub.join(ws, user, session, ip)
    try:
        social_counters.joined(realtime.hub, conn)  # до первого await: первая ли это вкладка человека после перерыва
        await realtime.hub.send(conn, {"type": "hello", "user_id": conn.user_id or None,
                                       "status": realtime.hub.status()})
        if conn.user_id:
            realtime.hub.spawn(realtime.hub.load_friends(conn))
            realtime.hub.spawn(social_counters.greet(realtime.hub, conn))  # числа колокольчика соцсети
        while True:
            await realtime.hub.handle(conn, await ws.receive_text())
    except WebSocketDisconnect:
        pass
    except Exception:  # noqa: BLE001 — сломанный кадр или обрыв: соединение закрывается, вкладка переподключится
        log.debug("Realtime connection %s ended with an error", conn.id, exc_info=True)
    finally:
        await realtime.hub.leave(conn)
        social_counters.left(realtime.hub, conn.user_id)
