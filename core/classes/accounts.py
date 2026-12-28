"""
Люди соцсети через её API: человек открытого профиля по @handle и вид человека для ответов AsoPlay.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Таблиц соцсети AsoPlay не читает (АП-Л5.3). Открытый профиль — с ключами клиента, без токена человека (clients.md,
раздел 10): /@profile{id} — сразу id, /@alias — GET /resolve?alias= (сообщество — «не найдено»), дальше
GET /users/{id}: имя, alias, аватар, deactivated (banned, deleted — профиля нет) и deleted (сам удалил аккаунт:
12 месяцев профиль на месте, с пометкой «Профиль удалён пользователем»). Ответы и «не найдено» помнятся, не больше
CACHE_MAX: человек по id — TTL секунд, alias → id — ALIAS_TTL (З23: alias сменил владельца, а события соцсети не
было — чужой профиль не дольше ALIAS_TTL); соцсеть не ответила — прошлый ответ, а без него Unavailable (профиль — 503).
Ждём её недолго (as_api.FAST). Общий сбой (сеть, тайм-аут, обслуживание) открывает окно core/classes/as_health.py —
в нём никого не спрашивают; отказ по одному адресу (5xx, лимит, испорченный ответ) — пауза только ему, RETRY секунд:
какие профили спрашивать, выбирают и гости. Почты и логина в открытом профиле нет. Вошедший человек — из GET /me
токеном его сессии (core/functions/session_people.py), вид у него тот же (person), плюс почта.
"""
from __future__ import annotations

import logging
import re
import threading
import time
from collections import OrderedDict
from typing import Any, Callable
from urllib.parse import quote

from core.classes import as_api, as_health
from core.config import animesocial

log = logging.getLogger("asoplay.profile")

TTL = 60.0
ALIAS_TTL = 5.0     # alias → id: всплеск одной страницы профиля (сводка, лента, списки) — одним вопросом
CACHE_MAX = 10_000  # записей в каждой памяти; сверх — сначала просроченные, потом самые давние
RETRY = 30.0        # отказ по одному адресу — столько секунд прошлый ответ или 503, без запроса
ALIAS = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}")
_PROFILE_ID = re.compile(r"profile([1-9][0-9]{0,9})")
# Окончательное «нет»: такого адреса или человека нет, адрес не по правилам соцсети
_NOT_FOUND = {"not_found", "validation_failed"}

_lock = threading.Lock()
_ids: OrderedDict[str, tuple[int | None, float]] = OrderedDict()  # alias → (id человека или None, когда спросили)
_people: OrderedDict[int, tuple[dict[str, Any] | None, float]] = OrderedDict()  # id → (человек или None, когда)
_retry: dict[str, float] = {}  # адрес запроса → до какого времени (monotonic) его не спрашивать


class Unavailable(Exception):
    """Соцсеть не ответила, а прошлого ответа нет."""


# ---------- вид человека ----------
def _url(value: Any) -> str:
    """Адрес картинки из ответа соцсети: только http(s), иначе пусто."""
    return value if isinstance(value, str) and value.startswith(("https://", "http://")) else ""


def person(user: dict[str, Any], *, email: bool = False) -> dict[str, Any]:
    """Человек соцсети (User или Me API v2) для ответа AsoPlay: id, имя, alias, handle, аватары и ссылки; email — ещё
    и почта (только в ответ самому человеку). Имени нет — handle, никогда не почта. Аватара нет — заглушка из
    настроек соцсети, адреса картинок — как их дала соцсеть."""
    uid = int(user["id"])
    alias = user.get("alias") if isinstance(user.get("alias"), str) else ""
    alias = alias.strip() if ALIAS.fullmatch(alias.strip()) else ""
    handle = alias or f"profile{uid}"
    name = " ".join(str(user.get(k) or "").strip() for k in ("first_name", "last_name")).strip()
    avatar = user.get("avatar") if isinstance(user.get("avatar"), dict) else {}
    medium, small = _url(avatar.get("medium")), _url(avatar.get("small"))
    fallback = animesocial.avatar_url(uid, None)
    out: dict[str, Any] = {
        "id": uid,
        "name": name or handle,
        "alias": alias or None,
        "handle": handle,
        "profile_path": f"/@{handle}",
        "avatar": medium or small or fallback,
        "avatar_small": small or medium or fallback,
        "profile_url": animesocial.profile_url(uid),
    }
    if email:
        out["email"] = str(user.get("email") or "") or None
    return out


# ---------- открытый профиль ----------
def _remember(cache: OrderedDict, key: Any, value: Any, now: float) -> None:
    """Запомнить ответ (под _lock); сверх CACHE_MAX выкинуть просроченные, а если мало — самые давние."""
    cache[key] = (value, now)
    cache.move_to_end(key)
    if len(cache) <= CACHE_MAX:
        return
    for old in [k for k, (_, at) in cache.items() if now - at >= TTL]:
        del cache[old]
    while len(cache) > CACHE_MAX:
        cache.popitem(last=False)


def _ask(cache: OrderedDict, key: Any, path: str, parse: Callable[[Any], Any], ttl: float = TTL) -> Any:
    """Ответ соцсети на GET path через память: моложе ttl — из неё, «нет» помнится так же. Соцсеть не ответила —
    прошлый ответ любой давности, а без него Unavailable; общий сбой — окно as_health, отказ по этому адресу — его
    пауза RETRY."""
    now = time.monotonic()
    with _lock:
        known = cache.get(key)
        paused = _retry.get(path, 0.0) > now
    if known and now - known[1] < ttl:
        return known[0]
    if not (as_health.down() or paused):
        try:
            value = parse(as_api.call("GET", path, timeout=as_api.FAST))
            with _lock:
                _remember(cache, key, value, now)
                _retry.pop(path, None)
            return value
        except as_api.ASApiError as exc:
            if exc.code in _NOT_FOUND:
                with _lock:
                    _remember(cache, key, None, now)
                return None
            log.warning("Could not ask the social network for %s: %s %s", path.split("?")[0], exc.status, exc.code)
            if as_health.transport(exc):
                as_health.mark_down(exc.retry_after)
            else:
                if exc.code == "invalid_client":
                    as_health.keys_work()  # ключи сломаны — окно для всех, иначе запросы гостей выбьют предел соцсети
                with _lock:  # своя пауза этому адресу; брошенные паузы чистятся, когда их много
                    if len(_retry) >= CACHE_MAX:
                        _retry.clear()
                    _retry[path] = now + RETRY
    if known:
        return known[0]
    raise Unavailable(path.split("?")[0])


def _user_id(data: Any) -> int | None:
    """Ответ /resolve → id человека; сообщество или испорченный ответ — None."""
    if isinstance(data, dict) and data.get("type") == "user" and type(data.get("id")) is int and data["id"] > 0:
        return data["id"]
    return None


def _public(data: Any) -> dict[str, Any] | None:
    """Ответ /users/{id} → человек открытого профиля, deactivated и deleted; испорченный ответ — None."""
    if not isinstance(data, dict) or type(data.get("id")) is not int or data["id"] < 1:
        return None
    out = person(data)
    out["deactivated"] = data["deactivated"] if isinstance(data.get("deactivated"), str) else None
    out["deleted"] = data.get("deleted") is True
    return out


def by_id(user_id: int) -> dict[str, Any] | None:
    """Человек открытого профиля по id (с deactivated) или None — такого нет; соцсеть не ответила — Unavailable."""
    return _ask(_people, int(user_id), f"/users/{int(user_id)}", _public)


def resolve_handle(handle: str) -> dict[str, Any] | None:
    """@alias или @profile{id} → человек открытого профиля (без почты и логина, с deactivated) или None — такого нет.
    alias → id помнится ALIAS_TTL, человек по id — TTL. Соцсеть не ответила, а прошлого ответа нет, — Unavailable."""
    handle = (handle or "").strip().lstrip("@")
    found = _PROFILE_ID.fullmatch(handle)
    if found:
        user_id: int | None = int(found.group(1))
    elif ALIAS.fullmatch(handle):
        user_id = _ask(_ids, handle, "/resolve?alias=" + quote(handle, safe=""), _user_id, ALIAS_TTL)
    else:
        return None
    return by_id(user_id) if user_id else None


def forget(user_id: int) -> None:
    """Страница человека изменилась (имя, alias, аватар, бан, удаление): следующий вопрос о нём — снова в соцсеть."""
    with _lock:
        _people.pop(user_id, None)
        for alias in [a for a, (uid, _) in _ids.items() if uid == user_id]:
            del _ids[alias]
