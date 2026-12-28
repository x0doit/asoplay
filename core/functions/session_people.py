"""
Человек сессии AsoPlay — из соцсети (АП-Л5.3): память на сессию и один запрос /me на сессию. Сам запрос и что значит
отказ соцсети — core/functions/session_me.py; таблиц соцсети AsoPlay не читает.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Память — FRESH секунд; первый ответ — из входа (remember); profile_info её старит (expire_user), бан стирает
(forget_user). /me — один на сессию (_Flight): пока он в пути, у кого есть память — берёт её, остальные ждут его ответа
до WAIT. force (profile_info) — дождаться запроса в пути (он мог уйти до изменения) и спросить самому: ответ — только
свежий, без памяти. Общий сбой (core/classes/as_health.py) и пауза сессии (session_me.paused) — память или
Unavailable, без запроса. Читать можно, пока заданы ключи клиента и AV_TOKEN_KEY: флаг входа и панель не мешают.
Исходы применяет core/functions/sessions.py: человек с почтой; Gone — сессии больше нет (banned — бан, deleted — сам
удалил аккаунт); Unavailable.
"""
from __future__ import annotations

import threading
import time
from collections import OrderedDict
from typing import Any

from core.classes import accounts, as_api, as_health, token_box
from core.functions import session_me
from core.functions.session_me import Gone, Unavailable

FRESH = 600.0
CACHE_MAX = 10_000  # сессий в памяти; сверх — самые давние
WAIT = 10.0         # сколько запрос без памяти ждёт чужой запрос /me той же сессии

_lock = threading.Lock()
_memory: OrderedDict[str, tuple[dict[str, Any], float]] = OrderedDict()  # сессия → (человек, когда взят)
_flights: dict[str, _Flight] = {}  # сессия → её запрос /me в пути

__all__ = ["Gone", "Unavailable", "expire_user", "forget", "forget_user", "fresh", "get", "put", "readable", "remember"]


class _Flight:
    """Запрос /me одной сессии в пути: его ответ (found) или исход (error) ждут другие запросы этой сессии."""

    def __init__(self):
        """Пустой: ответа ещё нет."""
        self.done = threading.Event()
        self.found: dict[str, Any] | None = None
        self.error: BaseException | None = None


def readable() -> bool:
    """Можно ли прочитать человека: заданы ключи клиента AsoPlay и ключ шифрования токенов."""
    return as_api.configured() and token_box.available()


# ---------- память ----------
def put(session: str, found: dict[str, Any]) -> None:
    """Запомнить человека сессии (и перечитанного — в другие его сессии); сверх CACHE_MAX — самые давние."""
    with _lock:
        _memory[session] = (found, time.monotonic())
        _memory.move_to_end(session)
        while len(_memory) > CACHE_MAX:
            _memory.popitem(last=False)


def _known(session: str) -> tuple[dict[str, Any], float] | None:
    """Человек сессии из памяти и когда он взят."""
    with _lock:
        return _memory.get(session)


def fresh(session: str) -> bool:
    """Память сессии моложе FRESH."""
    known = _known(session)
    return known is not None and time.monotonic() - known[1] < FRESH


def remember(session: str, me: dict[str, Any]) -> dict[str, Any]:
    """Человек из user ответа входа или обмена — сразу в память сессии; ответ — он же."""
    found = accounts.person(me, email=True)
    put(session, found)
    return found


def forget(session: str) -> None:
    """Сессия закрыта: её человека больше не помнить."""
    with _lock:
        _memory.pop(session, None)


def forget_user(user_id: int) -> list[str]:
    """Бан: забыть человека во всех его сессиях; ответ — эти сессии."""
    with _lock:
        mine = [session for session, (found, _) in _memory.items() if found["id"] == user_id]
        for session in mine:
            del _memory[session]
    return mine


def expire_user(user_id: int) -> list[str]:
    """profile_info: память его сессий — устаревшая (следующий вопрос — в соцсеть), но остаётся ответом, если соцсеть
    не ответит. Ответ — эти сессии."""
    with _lock:
        mine = [session for session, (found, _) in _memory.items() if found["id"] == user_id]
        for session in mine:
            _memory[session] = (_memory[session][0], float("-inf"))
    return mine


# ---------- один запрос на сессию ----------
def _follow(flight: _Flight) -> dict[str, Any]:
    """Ответ чужого запроса /me той же сессии: его человек, Gone (бан и удаление — с ним) или Unavailable."""
    if not flight.done.wait(WAIT) or flight.found is None:
        raise Gone(flight.error.banned, flight.error.deleted) if isinstance(flight.error, Gone) else Unavailable()
    return flight.found


def get(session: str, user_id: int, user_ip: str = "", user_agent: str = "", *, force: bool = False) -> dict[str, Any]:
    """Человек сессии user_id: моложе FRESH — из памяти, иначе GET /me её токеном (один на сессию). force — только
    свежий ответ соцсети. Gone и Unavailable — см. session_me."""
    known = None if force else _known(session)
    if known and time.monotonic() - known[1] < FRESH:
        return known[0]
    if not readable() or as_health.down() or session_me.paused(session):
        if known:
            return known[0]
        raise Unavailable()
    for _ in range(3):
        with _lock:
            flight = _flights.get(session)
            if flight is None:
                flight = _flights[session] = _Flight()
                break
        if not force:
            return known[0] if known else _follow(flight)  # пока чужой запрос в пути — память
        flight.done.wait(WAIT)  # force: чужой запрос мог уйти до изменения — дождаться его и спросить самому
    else:
        raise Unavailable()
    try:
        flight.found = session_me.fetch(session, user_id, user_ip, user_agent)
        put(session, flight.found)
        return flight.found
    except BaseException as exc:
        flight.error = exc
        if isinstance(exc, Unavailable) and known:
            return known[0]
        raise
    finally:
        with _lock:
            _flights.pop(session, None)
        flight.done.set()
