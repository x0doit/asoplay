"""
Соцсеть и состояние сервера в живом соединении: события Anime Social людям AsoPlay, кадры «lists», status.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Соцсеть присылает события людям AsoPlay (core/classes/as_realtime.py): друг зашёл в соцсеть или вышел, изменилась
дружба, страницу заблокировали или человек сам удалил аккаунт (вход закрыт; удалил — его друзьям кадр
friend_deleted), сменил имя, адрес страницы или аватар (profile_info: его вкладкам — кадр me с ним самим, почта —
только им). Состояние сервера (status — то, что раньше вкладки спрашивали у /health раз в 30 секунд) приходит при
подключении и при изменении; его даёт status_provider — связывает core.py. Сигнал account_erased и каждое
подключение к соцсети (snapshot_ok) — повод для прохода стирания (core/functions/erasure_schedule.py), а подключение —
и для сверки сессий; client_session_ended — для сверки сессий человека. HubSocial — миксин Hub: своего состояния нет.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any, Callable

from core.classes import accounts
from core.config import animesocial
from core.functions import erasure_schedule, friends as friend_data, presence, presence_batch, sessions, social_counters

log = logging.getLogger("asoplay.realtime")

# Что из profile_info меняет шапку, профиль и кадры друзьям
SHOWN = {"name", "alias", "avatar"}

# Задаёт core/core.py: состояние сервера для вкладок. Не связан — status() бросает RuntimeError, а не отдаёт тихое
# «всё хорошо, источников нет»
status_provider: Callable[[], dict[str, Any]] | None = None


def brief(user: dict[str, Any]) -> dict[str, Any]:
    """Кто это — для событий друзьям: те же поля, что у друга в /account/friends; без почты."""
    uid = int(user["id"])
    avatar = user.get("avatar") or None
    if avatar == animesocial.avatar_url(uid, None):
        avatar = None
    return {"id": uid, "name": user.get("name") or f"id{uid}", "avatar": avatar,
            "profile_path": user.get("profile_path") or f"/@profile{uid}"}


class HubSocial:
    """Соцсеть и состояние сервера: события Anime Social людям AsoPlay, кадры «lists» и status.

    Миксин Hub (core/functions/realtime.py): своего состояния нет. Берёт у Hub:
    - атрибуты из Hub.__init__: _loop, _status, briefs, by_user, conns, friends;
    - методы Hub: close, send, spawn;
    - методы HubPresence: set_friends, lists_to_friends; HubBackground: check_soon."""
    async def social_snapshot(self) -> dict[str, Any]:
        """Снимок для соцсети при каждом подключении: запасной пакет (кто на AsoPlay, что смотрит) и hidden — у кого
        вкладки есть, но «в сети» его не показывать (фон, простой, hide_presence; clients.md 9.1). В пакете 9.4 его
        нет."""
        batch = await asyncio.to_thread(presence_batch.build_batch)
        return {**batch, "hidden": sorted(presence.presence.around() - set(batch["users"]))[:10_000]}

    async def _to_people(self, user_ids: list[int], frame: dict[str, Any]) -> None:
        """Кадр во все вкладки этих людей."""
        for uid in user_ids:
            for conn_id in list(self.by_user.get(uid, ())):
                conn = self.conns.get(conn_id)
                if conn:
                    await self.send(conn, frame)

    async def on_social_event(self, name: str, data: dict[str, Any], to: list[int]) -> None:
        """Событие соцсети людям AsoPlay (clients.md, 9.2). Кому — решила соцсеть (`to`)."""
        if name == "presence":
            uid = data.get("user_id")
            if not isinstance(uid, int):
                return
            await self._to_people(to, {"type": "social_presence", "user_id": uid,
                                       "online_where": data.get("online_where"), "last_seen": data.get("last_seen")})
        elif name == "profile_friend":
            other, status = data.get("user_id"), data.get("status")
            if not isinstance(other, int) or status not in ("friends", "incoming", "outgoing", "none"):
                return
            for viewer in to:
                if viewer == other:
                    continue
                friend_data.forget_friends(viewer)
                if viewer not in self.by_user:
                    continue
                ids = set(self.friends.get(viewer, frozenset()))
                if status == "friends":
                    ids.add(other)
                else:
                    ids.discard(other)
                self.set_friends(viewer, frozenset(ids))
                await self._to_people([viewer], {"type": "friendship", "user_id": other, "status": status})
        elif name in ("account_banned", "account_deleted"):
            uid = data.get("user_id")
            if not isinstance(uid, int):
                return
            await self.account_closed(uid, deleted=name == "account_deleted")
        elif name == "client_session_ended" and type(data.get("user_id")) is int:
            self.check_person(data["user_id"])  # соцсеть закрыла его сессию у AsoPlay: сверка (HubBackground)
        elif name == "profile_info":
            self.spawn(self.profile_changed(data))  # /me — своей задачей: кадры соцсети за ним не ждут
        elif name == "client_comment":
            await self.comment_event(data)  # вкладкам, подписанным на эту ветку (HubComments)
        elif name in ("notify", "account_state"):
            social_counters.changed(self, to)  # числа колокольчика: новое уведомление, сообщение, заявка, прочитано
        elif name == "snapshot_ok":
            erasure_schedule.soon()  # первым — сбой ниже не съест повод: стёртые за время разрыва (§18)
            self.check_soon()  # и вход, закрытый за время разрыва (бан, удаление): сверка сессий с вкладками
            social_counters.catch_up(self)  # снимок принят: события разрыва потеряны — числа колокольчика заново
        elif name == "account_erased":
            erasure_schedule.soon()  # соцсеть стёрла кого-то насовсем: забрать список сразу (сигнал без to и данных)

    async def account_closed(self, uid: int, *, deleted: bool) -> None:
        """Страницу заблокировали или человек сам удалил аккаунт (clients.md, 9.2): его профиль забыть, все его сессии
        закрыть, вкладки — 4001; удалил сам — с причиной account_deleted (вкладка напишет «Аккаунт удалён»; её ставим
        до первого ожидания — закрытие сверкой сессий уйдёт с ней же), а его друзьям в открытых вкладках — кадр
        friend_deleted: пометка «Профиль удалён» сразу. Бан — без причины, как всегда."""
        ending = "account_deleted" if deleted else ""

        def mark() -> list[Any]:
            """Его открытые вкладки; удалил сам — каждой причина закрытия (если её ещё нет)."""
            conns = [self.conns[c] for c in self.by_user.get(uid, ()) if c in self.conns]
            for conn in conns:
                conn.ending = ending or conn.ending
            return conns

        mark()
        accounts.forget(uid)  # открытого профиля у него больше нет — без ожидания памяти ответа
        try:
            await asyncio.to_thread(sessions.revoke_user_sessions, uid)
        except Exception:  # noqa: BLE001 — вкладки закроем всё равно; сессии закроет сверка
            log.exception("Could not revoke the sessions of a %s account", "deleted" if deleted else "banned")
        for conn in mark():  # и вкладки, открытые за время закрытия сессий
            await self.close(conn, 4001)
        if deleted:
            viewers = [viewer for viewer, ids in self.friends.items() if uid in ids and viewer != uid]
            await self._to_people(viewers, {"type": "friend_deleted", "user_id": uid})

    async def profile_changed(self, data: dict[str, Any]) -> None:
        """profile_info: имя, адрес страницы или аватар человека изменились — его открытый профиль забыть, его самого
        перечитать (GET /me одной из его живых сессий), его вкладкам — кадр me, друзьям — новое имя в кадрах."""
        uid, changed = data.get("user_id"), data.get("changed")
        changed = [changed] if isinstance(changed, str) else changed
        if type(uid) is not int or (isinstance(changed, list) and not SHOWN & {str(c) for c in changed}):
            return
        accounts.forget(uid)
        conns = [self.conns[c] for c in self.by_user.get(uid, ()) if c in self.conns]
        found = await asyncio.to_thread(sessions.refresh_person, uid, list(dict.fromkeys(c.session for c in conns)))
        if found is None:
            return
        fresh = brief(found)
        for conn in conns:
            conn.brief = fresh
        if uid in self.briefs:
            self.briefs[uid] = fresh
        await self._to_people([uid], {"type": "me", "user": found})

    async def lists_changed(self, user_id: int, items: list[dict[str, Any]], activity: bool | None = None) -> None:
        """Записи списков человека сменились (правило 30 дней, досмотр, прогресс, ручные смены): кадр «lists» во все его
        вкладки, друзьям на сайте — friend_lists; activity — только у ручных смен (core/functions/personal_live.py)."""
        extra = {} if activity is None else {"activity": bool(activity)}
        await self._to_people([user_id], {"type": "lists", "items": items, **extra})
        await self.lists_to_friends(user_id, items)

    def lists_changed_from_thread(self, user_id: int, items: list[dict[str, Any]],
                                  activity: bool | None = None) -> None:
        """lists_changed из потока или из обработчика в цикле хаба (правило 30 дней, досмотр, ручные смены)."""
        if self._loop is not None:
            asyncio.run_coroutine_threadsafe(self.lists_changed(user_id, items, activity), self._loop)

    def later_from_thread(self, delay: float, callback: Callable[..., Any], *args: Any) -> bool:
        """callback(*args) в цикле хаба через delay секунд — из любого потока; хаб не запущен — False."""
        loop = self._loop
        if loop is None or loop.is_closed():
            return False
        loop.call_soon_threadsafe(loop.call_later, delay, callback, *args)
        return True

    def status(self) -> dict[str, Any]:
        """Состояние сервера для вкладок — от status_provider (его связывает core.py; не связан — RuntimeError).
        Сбой поставщика — последнее известное состояние, а пока его нет — ok: False без источников и остывающих (тот же
        вид кадра): случайный сбой не перекрашивает вкладкам статус ни в «всё хорошо», ни в «всё плохо»."""
        if status_provider is None:
            raise RuntimeError("Server status is not bound: core.py sets realtime_social.status_provider = … "
                               "before serving requests")
        try:
            return status_provider()
        except Exception:  # noqa: BLE001
            log.exception("Could not read the server status for realtime")
            if self._status is not None:
                return self._status
            return {"ok": False, "sources": [], "cooling": []}

    async def broadcast_status(self) -> None:
        """Состояние сервера и решения панели Anime Social — всем вкладкам, если что-то поменялось."""
        status = self.status()
        if self._status is not None and status != self._status:
            for conn in list(self.conns.values()):
                await self.send(conn, {"type": "status", "status": status})
        self._status = status

    def status_changed_from_thread(self) -> None:
        """broadcast_status из обычного обработчика (поток) или из цикла хаба (таймер остывания)."""
        if self._loop is not None:
            asyncio.run_coroutine_threadsafe(self.broadcast_status(), self._loop)
