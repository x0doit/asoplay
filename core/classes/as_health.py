"""
Соцсеть на пути запроса страницы: окно «соцсеть лежит» и проверка ключей клиента AsoPlay.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Окно — DOWN_FOR секунд (Retry-After — до 300), людей и открытые профили в нём не спрашивают, а отвечают памятью,
гостем или 503. Открывает его только общий сбой: транспорт (сеть, тайм-аут — unavailable), 503 maintenance или ключи
клиента, не принятые на запросе одними ключами (keys_work). Отказ по одной сессии или одному профилю (422, 429, 5xx,
испорченный ответ, чужой токен) окно не открывает: у них своя пауза (core/functions/session_me.py,
core/classes/accounts.py). invalid_client на токене человека — либо не работают наши ключи (настройка), либо токен
выдан другому клиенту (сессия); keys_work отличает это пробой одними ключами, начатой после отказа: прошлому «работают»
не верят. Проба — одна за раз, «работают» — только её успешный ответ (помнится KEYS_TTL секунд): после 30 ответов
invalid_client одному адресу за 10 минут соцсеть отвечает 429, и такой ответ пробы ничего не доказывает.
"""
from __future__ import annotations

import logging
import threading
import time

from core.classes import as_api

log = logging.getLogger("asoplay.as_api")

DOWN_FOR = 30.0
KEYS_TTL = 60.0

_lock = threading.Lock()
_probe = threading.Lock()  # проба ключей — одна за раз: остальные ждут её ответа
_down_until = [0.0]       # до какого времени (monotonic) соцсеть считается лежащей
_keys = [None, float("-inf")]  # ответ последней пробы ключей и когда она начата (monotonic)


def transport(exc: as_api.ASApiError) -> bool:
    """Общий сбой соцсети: сеть или тайм-аут (unavailable) либо обслуживание (503 maintenance)."""
    return exc.code == "unavailable" or (exc.status == 503 and exc.code == "maintenance")


def mark_down(retry_after: int = 0) -> None:
    """Общий сбой: DOWN_FOR секунд (или Retry-After соцсети, до 5 минут) её не спрашивать."""
    wait = min(300.0, max(DOWN_FOR, float(retry_after or 0)))
    with _lock:
        _down_until[0] = max(_down_until[0], time.monotonic() + wait)


def down() -> bool:
    """Идёт окно после общего сбоя: отвечать памятью, гостем или 503 — без запроса."""
    return time.monotonic() < _down_until[0]


def _answer(after: float | None) -> bool | None:
    """Подходящий ответ последней пробы: без after — моложе KEYS_TTL; с after — начатой не раньше after."""
    with _lock:
        known, started = _keys
    if known is None:
        return None
    if after is None:
        return known if time.monotonic() - started < KEYS_TTL else None
    return known if started >= after else None


def keys_work(after: float | None = None) -> bool | None:
    """Работают ли ключи клиента AsoPlay — проба одними ключами, без токена человека (GET /users?ids=1), одна за раз;
    её ответ помнится KEYS_TTL секунд. True — только успешная проба; False — проба получила invalid_client: ошибка
    в журнал и окно, никого не закрывают; прочее (сеть, 429, 5xx, испорченный ответ) — None, не запоминается.
    after (monotonic) — нужна проба, начатая не раньше: на invalid_client человека прошлому «работают» не верим."""
    known = _answer(after)
    if known is not None:
        return known
    with _probe:
        known = _answer(after)  # пока ждали, пробу сделал другой запрос
        if known is not None:
            return known
        started = time.monotonic()
        try:
            as_api.call("GET", "/users?ids=1", timeout=as_api.FAST)
            works = True
        except as_api.ASApiError as exc:
            if transport(exc):
                mark_down(exc.retry_after)
            if exc.code != "invalid_client":
                return None
            works = False
        with _lock:
            _keys[:] = [works, started]
    if not works:
        log.error("Anime Social rejected the client keys (AV_AS_CLIENT_ID / AV_AS_CLIENT_SECRET): nobody is logged out")
        mark_down(int(KEYS_TTL))
    return works
