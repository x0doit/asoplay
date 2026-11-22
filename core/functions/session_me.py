"""
Человек сессии из соцсети: GET /me токеном сессии и что значит её отказ. Память и один запрос на сессию —
core/functions/session_people.py.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Токен не принят (401, кроме invalid_client) — один повтор с сохранённым (его заменило параллельное обновление) или
обновлённым токеном. Что значит отказ:
- связи нет или мёртвым кодом ответило само обновление (оно и удалило связь) — Gone;
- связь не расшифровывается (сменился AV_TOKEN_KEY) — Unavailable и ошибка в журнал раз в минуту, никого не закрывают;
- сеть, тайм-аут, обслуживание — общее окно core/classes/as_health.py;
- invalid_client: проба одними ключами, начатая после отказа, успешна (as_health.keys_work) — токен чужой, связь
  удаляется, Gone; ключи не работают — настройка: окно и ошибка в журнал; проба не ответила — пауза; никого не закрывают;
- прочее (422, 429, 5xx, испорченный ответ) — пауза только этой сессии RETRY секунд (или Retry-After, до 10 минут):
  память или гость, без запросов.
Другой человек в ответе — чужая связь отзывается (Gone), бан — Gone(banned). Почта — ни в журнал, ни в кадры другим.
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Any, NoReturn

from core.classes import accounts, as_api, as_health, as_sessions, as_tokens

log = logging.getLogger("asoplay.as_login")

RETRY = 60.0
PAUSE_MAX = 10_000  # сессий на паузе; сверх — истёкшие паузы выбрасываются

_lock = threading.Lock()
_paused: dict[str, float] = {}  # сессия → до какого времени (monotonic) её не спрашивать
_locked_logged = [float("-inf")]


class Gone(Exception):
    """Сессии больше нет; banned — страницу человека заблокировали: закрыть все его сессии."""

    def __init__(self, banned: bool = False):
        """banned — страница заблокирована, а не только эта сессия."""
        super().__init__("banned" if banned else "gone")
        self.banned = banned


class Unavailable(Exception):
    """Соцсеть не ответила (или эта сессия на паузе), а прошлого ответа нет."""


def paused(session: str) -> bool:
    """Сессия на паузе после отказа соцсети по ней."""
    with _lock:
        return _paused.get(session, 0.0) > time.monotonic()


def _pause(session: str, retry_after: int = 0) -> NoReturn:
    """Отказ по этой сессии: RETRY секунд (или Retry-After, до 10 минут) — память или гость, без запросов."""
    now = time.monotonic()
    with _lock:
        if len(_paused) >= PAUSE_MAX:
            for key in [key for key, until in _paused.items() if until <= now]:
                del _paused[key]
        _paused[session] = now + min(600.0, max(RETRY, float(retry_after or 0)))
    raise Unavailable()


def _failed(session: str, exc: as_api.ASApiError) -> NoReturn:
    """Что значит отказ соцсети на обновление токена или /me этой сессии — см. выше."""
    log.warning("Anime Social refused a session's /me or token refresh: %s %s", exc.status, exc.code)
    if as_health.transport(exc):
        as_health.mark_down(exc.retry_after)
        raise Unavailable()
    if exc.code == "invalid_client" and as_health.keys_work(after=time.monotonic()) is True:  # проба после отказа
        log.warning("The session's Anime Social token belongs to another client: closing the session")
        as_tokens.delete(session)
        raise Gone()
    _pause(session, exc.retry_after)


def _token(session: str, user_ip: str, user_agent: str, stale: str | None = None) -> str:
    """Токен для /me (stale — не принятый только что). Связи нет — Gone; не расшифровывается — Unavailable."""
    try:
        token = as_sessions.access_token(session, user_ip, user_agent, stale=stale, strict=True)
    except as_api.ASApiError as exc:
        _failed(session, exc)
    if token is not None:
        return token
    state = as_tokens.state(session)
    if state == "none":
        raise Gone()  # связи не было или её удалило мёртвое обновление
    if state == "locked" and time.monotonic() - _locked_logged[0] >= 60:
        _locked_logged[0] = time.monotonic()
        log.error("Anime Social session tokens do not decrypt (AV_TOKEN_KEY changed?): nobody is logged out")
    raise Unavailable()


def _me(session: str, user_ip: str, user_agent: str) -> dict[str, Any]:
    """GET /me токеном сессии; не принят (401) — один повтор с сохранённым или обновлённым токеном."""
    token = _token(session, user_ip, user_agent)
    for attempt in (0, 1):
        try:
            data = as_api.call("GET", "/me", token=token, user_ip=user_ip, user_agent=user_agent, timeout=as_api.FAST)
        except as_api.ASApiError as exc:
            if not attempt and exc.status == 401 and exc.code != "invalid_client":
                token = _token(session, user_ip, user_agent, stale=token)
                continue
            _failed(session, exc)
        if isinstance(data, dict):
            return data
        break
    _pause(session)


def fetch(session: str, user_id: int, user_ip: str, user_agent: str) -> dict[str, Any]:
    """Человек сессии user_id из соцсети: другой id — чужая связь отзывается (Gone), бан — Gone(banned)."""
    me = _me(session, user_ip, user_agent)
    if type(me.get("id")) is not int or me["id"] != user_id:
        log.warning("Anime Social answered /me for another person on a session of %s: closing it", user_id)
        as_sessions.end_session(session, user_ip, user_agent)
        raise Gone()
    if me.get("banned"):
        raise Gone(banned=True)
    return accounts.person(me, email=True)
