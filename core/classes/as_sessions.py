"""
Сессии соцсети у сессий AsoPlay: обновление токенов, связь, выход; включён ли вход через соцсеть.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

После входа через Anime Social (кнопкой или паролем) у сессии AsoPlay есть своя сессия устройства в соцсети. Её
токены лежат в aviev_as_sessions зашифрованными (core/classes/as_tokens.py) и обновляются по одному на сессию:
повтор того же токена обновления соцсеть считает кражей. Соцсеть при обновлении заменяет токен доступа на месте, и
запрос, ушедший с прежним, получает 401 unauthorized — тем же кодом, что у завершённой сессии. Поэтому связь
удаляется, только когда мёртвым кодом ответило само обновление или упавший токен всё ещё её (forget_if_dead); иначе
запрос повторяется с сохранённым токеном (access_token с stale). Выход из AsoPlay отзывает сессию и в соцсети.
"""
from __future__ import annotations

import hashlib
import logging
import threading
import time
from typing import Any

from core.classes import as_api, as_tokens, token_box
from core.config import config

log = logging.getLogger("asoplay.as_login")

# Токен доступа обновляем заранее, за минуту до конца
_REFRESH_MARGIN = 60
# Сессия соцсети больше не работает: ответ на обновление — конец, ответ на запрос — если токен всё ещё её
_DEAD_SESSION = {"invalid_refresh_token", "session_expired", "session_revoked", "unauthorized"}
# Обновление — по одному на сессию: повтор того же токена обновления соцсеть считает кражей
_refresh_locks = [threading.Lock() for _ in range(64)]


def enabled() -> bool:
    """Вход через соцсеть включён: флаг AV_AS_LOGIN, ключи клиента AsoPlay и ключ шифрования токенов."""
    flag = config.as_login_flag()
    return flag and as_api.configured() and token_box.available()


def linked(cur: Any, user_id: int) -> bool:
    """Есть ли у человека живая сессия соцсети у AsoPlay (токен обновления не истёк). Курсор — вызывающего, чтобы
    проверка шла в его транзакции: события просмотра соцсеть засчитывает только таким людям."""
    cur.execute("SELECT 1 FROM `aviev_as_sessions` WHERE `user_id` = %s AND `refresh_expires_at` > %s LIMIT 1",
                (user_id, int(time.time())))
    return cur.fetchone() is not None


def _lock_for(session: str) -> threading.Lock:
    """Замок обновления этой сессии: обновление, удаление и замена связи не идут вперемешку."""
    return _refresh_locks[int(hashlib.sha256(session.encode("utf-8")).hexdigest()[:8], 16) % len(_refresh_locks)]


def access_token(session: str, user_ip: str = "", user_agent: str = "", *, stale: str | None = None,
                 strict: bool = False) -> str | None:
    """Действующий токен доступа сессии соцсети, при необходимости обновлённый; None — связи нет, она не
    расшифровывается или обновить не вышло (что именно — as_tokens.state). stale — токен, который соцсеть только что
    не приняла (401): сохранён уже другой — ответ он, без обновления (его заменил параллельный запрос); тот же —
    обновляется и до своего срока. Мёртвым кодом ответило само обновление — связь удаляется. strict — прочий отказ
    обновления не None, а его ASApiError: причину разбирает вызывающий (core/functions/session_me.py)."""
    with _lock_for(session):
        row = as_tokens.load(session)
        if row is None or row["access"] is None or row["refresh"] is None:
            return None
        if stale is not None and row["access"] != stale:
            return row["access"]  # его уже обновил параллельный запрос
        if stale is None and row["access_expires_at"] - _REFRESH_MARGIN > time.time():
            return row["access"]
        try:
            tokens = as_api.refresh(row["refresh"], user_ip, user_agent)
        except as_api.ASApiError as exc:
            if exc.code in _DEAD_SESSION:
                as_tokens.delete(session)
            elif strict:
                raise
            elif exc.code == "invalid_client":
                # Ключи AsoPlay не приняты: настройка, а не сессия человека — связь не удаляем
                log.error("Anime Social rejected the client keys (AV_AS_CLIENT_ID / AV_AS_CLIENT_SECRET)")
            else:
                log.warning("Anime Social token refresh failed: %s %s", exc.status, exc.code)
            return None
        as_tokens.update(session, tokens)
        return str(tokens["access_token"])


def forget_if_dead(session: str, exc: as_api.ASApiError, token: str) -> bool:
    """Соцсеть не приняла запрос токеном token: её сессия больше не работает (человек завершил «AsoPlay» в
    настройках соцсети, сменил пароль) — связь удаляется, но только если token всё ещё её. Сохранён уже другой (гонка
    с обновлением) или связь не расшифровывается — не удаляется. True — сессии соцсети больше нет."""
    if exc.code not in _DEAD_SESSION:
        return False
    try:
        with _lock_for(session):
            row = as_tokens.load(session)
            if row is not None and row["access"] != token:
                return False
            as_tokens.delete(session)
    except Exception:  # noqa: BLE001
        log.exception("Could not drop a dead Anime Social session")
    return True


def link(session: str, uid: int, tokens: dict[str, Any], user_ip: str = "", user_agent: str = "") -> None:
    """Связь сессии AsoPlay с новой сессией соцсети; прежняя сессия соцсети, если была, отзывается. Замена — под
    замком обновления этой сессии."""
    previous = access_token(session, user_ip, user_agent)
    if previous:
        logout_quietly(previous, user_ip, user_agent)
    with _lock_for(session):
        as_tokens.delete(session)
        as_tokens.insert(session, uid, tokens)


def logout_quietly(token: str, user_ip: str = "", user_agent: str = "") -> None:
    """Отозвать сессию соцсети её токеном доступа; отказ соцсети — только в журнал."""
    try:
        as_api.logout(token, user_ip, user_agent)
    except as_api.ASApiError as exc:
        log.info("Anime Social logout failed: %s %s", exc.status, exc.code)


def end_session(session: str, user_ip: str = "", user_agent: str = "") -> None:
    """Выход из AsoPlay отзывает сессию устройства AsoPlay в соцсети (вход на самом сайте соцсети
    остаётся). Сбой соцсети или базы выход не задерживает."""
    try:
        if token_box.available():
            token = access_token(session, user_ip, user_agent)
            if token:
                logout_quietly(token, user_ip, user_agent)
        as_tokens.delete(session)
    except Exception:  # noqa: BLE001 — выход из AsoPlay должен пройти в любом случае
        log.exception("Could not end the Anime Social session")
