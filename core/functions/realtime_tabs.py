"""
Вкладки в живом соединении: подключение, кадры вкладки и уход — HubTabs, миксин Hub (core/functions/realtime.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Conn — одно соединение вкладки. Кадр — не длиннее MAX_FRAME, не больше FRAME_LIMIT кадров за FRAME_WINDOW секунд от
вкладки; у человека — до MAX_TABS_PER_USER вкладок, у гостей с одного адреса — до MAX_GUESTS_PER_IP. Маршрут /ws и
протокол кадров — core/api/sections/realtime.py.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

from fastapi import WebSocket

from core.functions import presence
from core.functions.realtime_social import brief

MAX_FRAME = 4096
# Не больше 30 кадров за 10 секунд от вкладки; лишние не обрабатываются
FRAME_LIMIT, FRAME_WINDOW = 30, 10.0
MAX_TABS_PER_USER = 20
MAX_GUESTS_PER_IP = 30


@dataclass(eq=False)
class Conn:
    """Одно соединение вкладки: кто, с какого адреса, на экране ли, что смотрит, и её последние кадры."""
    ws: WebSocket
    id: int
    user_id: int
    session: str
    ip: str
    brief: dict[str, Any] | None
    visible: bool = False
    mal_id: int = 0
    title: str = ""
    comment_objects: frozenset[str] = frozenset()
    frames: list[float] = field(default_factory=list)
    ending: str = ""  # почему вход закрыт (account_deleted) — уходит причиной в кадре закрытия 4001

    def allow_frame(self, now: float) -> bool:
        """Не больше FRAME_LIMIT кадров за FRAME_WINDOW секунд; лишний кадр — False."""
        self.frames = [t for t in self.frames if now - t < FRAME_WINDOW]
        if len(self.frames) >= FRAME_LIMIT:
            return False
        self.frames.append(now)
        return True


class HubTabs:
    """Вкладки: место для новой, приём, кадры и уход.

    Миксин Hub (core/functions/realtime.py): своего состояния нет. Берёт у Hub:
    - атрибуты из Hub.__init__: _clock, _ids, briefs, by_user, conns, guests_by_ip;
    - метод Hub: send; методы HubPresence: publish, set_friends; HubComments: watch_comments, unwatch_comments."""
    # ----- подключение -----
    def has_room(self, user: dict[str, Any] | None, ip: str) -> bool:
        """Есть ли место ещё для одной вкладки: у человека — до MAX_TABS_PER_USER, у гостей с адреса — до
        MAX_GUESTS_PER_IP."""
        if user:
            return len(self.by_user.get(int(user["id"]), ())) < MAX_TABS_PER_USER
        return self.guests_by_ip.get(ip, 0) < MAX_GUESTS_PER_IP

    def join(self, ws: WebSocket, user: dict[str, Any] | None, session: str, ip: str) -> Conn:
        """Принять соединение: у человека — запомнить вкладку и кто он, гостя — посчитать по адресу."""
        conn = Conn(ws, next(self._ids), int(user["id"]) if user else 0, session if user else "", ip,
                    brief(user) if user else None)
        self.conns[conn.id] = conn
        if conn.user_id:
            self.by_user.setdefault(conn.user_id, set()).add(conn.id)
            self.briefs[conn.user_id] = conn.brief
        else:
            self.guests_by_ip[ip] = self.guests_by_ip.get(ip, 0) + 1
        return conn

    async def leave(self, conn: Conn) -> None:
        """Соединение закрылось: вкладку — из присутствия, друзьям — что изменилось; ушла последняя вкладка
        человека — забыть его друзей."""
        if self.conns.pop(conn.id, None) is None:
            return
        self.unwatch_comments(conn)
        if not conn.user_id:
            left = self.guests_by_ip.get(conn.ip, 1) - 1
            if left > 0:
                self.guests_by_ip[conn.ip] = left
            else:
                self.guests_by_ip.pop(conn.ip, None)
            return
        tabs = self.by_user.get(conn.user_id, set())
        tabs.discard(conn.id)
        if not tabs:
            self.by_user.pop(conn.user_id, None)
            # Некому больше раздавать события о его друзьях
            self.set_friends(conn.user_id, frozenset())
        presence.presence.close(conn.user_id, conn.id)
        await self.publish(conn.user_id)

    # ----- кадры браузера -----
    async def handle(self, conn: Conn, text: str) -> None:
        """Кадр вкладки: ping — pong; comments.watch — подписка на ветки; visible и watching — в присутствие
        и друзьям. Длинный, лишний или испорченный кадр — мимо."""
        if len(text) > MAX_FRAME or not conn.allow_frame(self._clock()):
            return
        try:
            frame = json.loads(text)
        except ValueError:
            return
        kind = frame.get("type") if isinstance(frame, dict) else None
        if kind == "ping":
            await self.send(conn, {"type": "pong"})
            return
        if kind == "comments.watch":  # и гостям: комментарии открыты всем
            self.watch_comments(conn, frame.get("objects"))
            return
        if not conn.user_id:
            return
        if kind == "visible":
            conn.visible = frame.get("value") is True
        elif kind == "watching":
            mal_id = frame.get("mal_id")
            ok = isinstance(mal_id, int) and not isinstance(mal_id, bool) and 0 < mal_id < presence.MAL_MAX
            conn.mal_id = mal_id if ok else 0
            conn.title = presence.clean_title(frame.get("title")) if ok else ""
        else:
            return
        presence.presence.tab(conn.user_id, conn.id, conn.visible, conn.mal_id, conn.title)
        await self.publish(conn.user_id)
