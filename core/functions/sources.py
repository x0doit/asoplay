"""
Источники видео: реестр, ключи найденного, шаг источника под сторожем (guard_source) и источники для плеера.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Реестр — core/functions/source_registry.py: скрейперы anicli-api (SOURCES) и свои клиенты (NATIVE_SOURCES); их загружает
startup() при запуске сервера (core/lifecycle.py), а снаружи его имена берут через этот модуль. Найденное — тайтл,
серия, озвучка — хранится в памяти под ключом: раздел /src/… (core/api/sections/sources) отдаёт ключ фронтенду и по нему
берёт объект на следующем шаге. Ключ помнит тайтл, для которого найден (request_title): по нему source_health считает
ошибки разбора — один кривой тайтл источник не остужает. Вызов источника по маршрутам, напрямую и через мост VPN, —
core/functions/source_routing.py.
"""
from __future__ import annotations

import asyncio
import time
import uuid
from contextvars import ContextVar
from typing import Any

from fastapi import HTTPException

from core.functions import site_settings, source_health
from core.functions.selfcheck import window as selfcheck_window
from core.functions.source_registry import (  # noqa: F401 — реестр; снаружи его имена берут через sources
    ANICLI, NATIVE_SOURCES, SOURCES, all_sources, get_extractor, startup,
)

# ---------- in-memory key cache for source objects ----------
_CACHE: dict[str, Any] = {}
# Тайтл текущего запроса /src/…: поиск ставит mal_id (или сам запрос), шаги по ключу — тайтл ключа
request_title: ContextVar[str | None] = ContextVar("request_title", default=None)
_TITLES: dict[str, str] = {}
# Ключ озвучки с кадром CVH → её следующие плееры по порядку: /src/videos берёт их (и даёт им ключи), если CVH уже не
# сыграет серию
_NEXT: dict[str, list[Any]] = {}


def put(obj: Any) -> str:
    """Запомнить найденное под новым ключом вместе с тайтлом запроса; больше 4000 — старейшая тысяча забывается."""
    k = uuid.uuid4().hex
    _CACHE[k] = obj
    title = request_title.get()
    if title is not None:
        _TITLES[k] = title
    if len(_CACHE) > 4000:
        for old in list(_CACHE.keys())[:1000]:
            _CACHE.pop(old, None)
            _TITLES.pop(old, None)
            _NEXT.pop(old, None)
    return k


def link_next(key: str, players: list[Any]) -> None:
    """Следующие плееры той же озвучки для ключа key — по порядку; забываются вместе с ключом; пусто — ничего."""
    if players:
        _NEXT[key] = list(players)


def next_of(key: str) -> list[Any]:
    """Следующие плееры той же озвучки (link_next); нет — пусто."""
    return list(_NEXT.get(key, ()))


def title_of(key: str) -> str | None:
    """Тайтл, для которого найдено то, что лежит под ключом; не знаем — None."""
    return _TITLES.get(key)


def get(key: str) -> Any:
    """Найденное по ключу; забыто — 410 «повторите поиск»."""
    obj = _CACHE.get(key)
    if obj is None:
        raise HTTPException(410, "объект устарел, повторите поиск")
    return obj


async def call(fn, *args, **kwargs):
    """Вызвать fn: корутину — дождаться, обычную функцию — в отдельном потоке."""
    if asyncio.iscoroutinefunction(fn):
        return await fn(*args, **kwargs)
    return await asyncio.to_thread(fn, *args, **kwargs)


def _source_unavailable(source: str) -> HTTPException:
    """503: источник остывает после череды сбоев — повторить через столько-то секунд."""
    wait = source_health.cooldown_remaining(source)
    return HTTPException(
        503,
        f"source '{source}' is cooling down after repeated failures; retry in {wait}s",
    )


async def guard_source(source: str, op: str, awaitable, timeout: float):
    """Дождаться шага источника за timeout и засчитать ему успех или сбой (source_health и окно зрителей
    самопроверки). Остывающий источник — сразу 503, а сам шаг отменяется."""
    if not source_health.is_available(source):
        cancel = getattr(awaitable, "cancel", None)
        close = getattr(awaitable, "close", None)
        if callable(cancel):
            cancel()
        elif callable(close):
            close()
        raise _source_unavailable(source)
    started = time.perf_counter()
    try:
        result = await asyncio.wait_for(awaitable, timeout=timeout)
    except HTTPException:
        raise
    except asyncio.TimeoutError as exc:
        source_health.mark_failure(source, f"{op} timeout after {timeout}s")
        selfcheck_window.source_attempt(source, op, request_title.get(), f"{op} timeout after {timeout}s")
        raise HTTPException(504, f"{op} timeout") from exc
    except Exception as exc:
        source_health.mark_failure(source, exc, request_title.get())
        selfcheck_window.source_attempt(source, op, request_title.get(), exc)
        raise
    else:
        elapsed = int((time.perf_counter() - started) * 1000)
        source_health.mark_success(source, elapsed)
        selfcheck_window.source_attempt(source, op, request_title.get())
        return result


# ---------- источники для плеера ----------
def player_sources() -> list[str]:
    """Источники для плеера: включённые в панели Anime Social, в её порядке, без тех, что сейчас остывают."""
    ready = set(source_health.available_sources(all_sources()))
    return [s for s in site_settings.source_order() if s in ready]


def player_cooling() -> list[str]:
    """Источники для плеера, что сейчас остывают и вернутся: включённые в панели Anime Social и загруженные, в её
    порядке. Зеркало player_sources — вместе они дают все такие источники. /health и кадры hello/status отдают оба
    списка: страница ждёт остывающие вместо «Видео пока не найдено» (design/EDDAS/js/player/status-watch.js)."""
    loaded = set(all_sources())
    ready = set(source_health.available_sources(loaded))
    return [s for s in site_settings.source_order() if s in loaded and s not in ready]
