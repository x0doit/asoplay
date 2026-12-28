"""
Человек сессии из соцсети: GET /me токеном сессии и что значит её отказ. Память и один запрос на сессию —
core/functions/session_people.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Токен не принят (401, кроме invalid_client) — один повтор с сохранённым (его заменило параллельное обновление) или
обновлённым токеном. Что значит отказ:
- связи нет или мёртвым кодом ответило само обновление (оно и удалило связь) — Gone;
- связь не расшифровывается (сменился AV_TOKEN_KEY) — Unavailable и ошибка в журнал раз в минуту, никого не закрывают;
- сеть, тайм-аут, обслуживание — общее окно core/classes/as_health.py;
- invalid_client: проба одними ключами, начатая после отказа, успешна (as_health.keys_work) — токен чужой, связь
  удаляется, Gone; ключи не работают — настройка: окно и ошибка в журнал; проба не ответила — пауза; никого не закрывают;
- окончательный для этого пути машинный код (final в get: email_unconfirmed, account_banned на /me/counters) —
  Refused: сессию не ставят на паузу (/me у неё работает); в журнал — только код, а текст отказа (в нём бывает почта) —
  ни в журнал, ни в цепочку исключения;
- прочее (422, 429, 5xx, испорченный ответ) — пауза только этой сессии RETRY секунд (или Retry-After, до 10 минут):
  память или гость, без запросов; get(pause=False) — без паузы (запрос не /me: его сбой /me не останавливает), просто
  Unavailable, повтор — у того, кто спрашивал.
Другой человек в ответе — чужая связь отзывается (Gone), бан — Gone(banned), сам удалил аккаунт — Gone(deleted).
Почта — ни в журнал, ни в кадры другим.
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
    """Сессии больше нет; banned — страницу человека заблокировали, deleted — он сам удалил аккаунт: закрыть все его
    сессии."""

    def __init__(self, banned: bool = False, deleted: bool = False):
        """banned — страница заблокирована, deleted — аккаунт удалён самим человеком, а не только эта сессия."""
        super().__init__("banned" if banned else "deleted" if deleted else "gone")
        self.banned = banned
        self.deleted = deleted


class Unavailable(Exception):
    """Соцсеть не ответила (или эта сессия на паузе), а прошлого ответа нет. С pause=False — retry_after её отказа и
    reason («код машинный_код», без текста): отступ — у того, кто спрашивал."""

    def __init__(self, retry_after: int = 0, reason: str = ""):
        """retry_after — Retry-After отказа, reason — его код."""
        super().__init__(reason)
        self.retry_after, self.reason = retry_after, reason


class Refused(Exception):
    """Окончательный отказ по этому пути (код из final в get): у сессии ответа нет и не будет, сессия не на паузе."""

    def __init__(self, status: int):
        """status — код HTTP отказа; текста отказа здесь нет."""
        super().__init__(status)
        self.status = status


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


def _failed(session: str, exc: as_api.ASApiError, pause: bool = True) -> NoReturn:
    """Что значит отказ соцсети на обновление токена или запрос этой сессии — см. выше; pause=False — без паузы."""
    if pause:  # без паузы в журнал пишет тот, кто спрашивал, — первую строку серии
        log.warning("Anime Social refused a session's /me or token refresh: %s %s", exc.status, exc.code)
    failed = Unavailable() if pause else Unavailable(exc.retry_after, f"{exc.status} {exc.code}")
    if as_health.transport(exc):
        as_health.mark_down(exc.retry_after)
        raise failed
    if exc.code == "invalid_client" and as_health.keys_work(after=time.monotonic()) is True:  # проба после отказа
        log.warning("The session's Anime Social token belongs to another client: closing the session")
        as_tokens.delete(session)
        raise Gone()
    if pause:
        _pause(session, exc.retry_after)
    raise failed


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


def get(session: str, path: str, user_ip: str, user_agent: str, *, final: tuple[str, ...] = (),
        pause: bool = True) -> dict[str, Any]:
    """GET path соцсети токеном сессии (/me, /me/counters): не принят (401) — один повтор с сохранённым или обновлённым
    токеном; final — машинные коды, окончательные для этого пути (Refused); pause=False — сбой без паузы сессии."""
    token = _token(session, user_ip, user_agent)
    for attempt in (0, 1):
        try:
            data = as_api.call("GET", path, token=token, user_ip=user_ip, user_agent=user_agent, timeout=as_api.FAST)
        except as_api.ASApiError as exc:
            if not attempt and exc.status == 401 and exc.code != "invalid_client":
                token = _token(session, user_ip, user_agent, stale=token)
                continue
            if exc.code in final:
                log.info("Anime Social refused %s for a session: %s %s", path, exc.status, exc.code)
                raise Refused(exc.status) from None  # без цепочки: в тексте отказа бывает почта
            _failed(session, exc, pause)
        if isinstance(data, dict):
            return data
        break
    if pause:
        _pause(session)
    raise Unavailable(0, "bad_response")


def fetch(session: str, user_id: int, user_ip: str, user_agent: str) -> dict[str, Any]:
    """Человек сессии user_id из соцсети: другой id — чужая связь отзывается (Gone), бан — Gone(banned), удалил
    аккаунт сам (СС-44.6: /me ему открыт, вход в AsoPlay — нет) — Gone(deleted)."""
    me = get(session, "/me", user_ip, user_agent)
    if type(me.get("id")) is not int or me["id"] != user_id:
        log.warning("Anime Social answered /me for another person on a session of %s: closing it", user_id)
        as_sessions.end_session(session, user_ip, user_agent)
        raise Gone()
    if me.get("banned"):
        raise Gone(banned=True)
    if me.get("deleted"):
        raise Gone(deleted=True)
    return accounts.person(me, email=True)
