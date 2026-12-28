"""
Запросы к апстримам через кеш на диске: повторы, паузы апстрима, один запрос на все одинаковые, устаревший кеш.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Записи кеша — core/classes/disk_cache.py, паузы апстримов — core/classes/upstream_pause.py; их имена
импортируются сюда и берутся через этот модуль (http_cache.cache_get, http_cache._rate_limited, …). _cache_get_any
(устаревший кеш) берёт cache_get из disk_cache: проверка, которая подменяет http_cache.cache_get и идёт через
настоящий cached_fetch, подменяет и http_cache._cache_get_any, иначе прочтёт диск (так в proxy_resilience, там же
сторож диска). Async-код читает и пишет кеш через cache_read, cache_read_any и cache_write — в потоке, теми же именами
модуля (подмены действуют). Пока апстрим на паузе (после 429 — любой, после сбоев соединения — каталога) и есть
устаревший кеш, отдаётся он. Сами запросы идут через core/classes/http.py (request, через модуль).
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any
from urllib.parse import urlparse

import httpx
from fastapi import HTTPException

from core.classes import http
from core.classes.disk_cache import _cache_get_any, cache_drop, cache_get, cache_key, cache_put
from core.classes.upstream_pause import (  # noqa: F401 — словари пауз и RATE_LIMIT_WAIT берут через http_cache
    RATE_LIMIT_WAIT, _paused, _rate_limited, _retry_after, _upstream_connect_failures, _upstream_retry_after,
)

log = logging.getLogger("asoplay.proxies")

SHIKI_ORIGIN = "https://shikimori.io"
SHIKI_HOST = urlparse(SHIKI_ORIGIN).hostname
SHIKI_HEADERS = {"User-Agent": "AsoPlay/1.1 (+https://asoplay.example.com)"}
_RETRY_STATUS_CODES = {500, 502, 503, 504}  # 429 не повторяется: пауза хоста по Retry-After
_pending_fetches: dict[tuple[str, float], asyncio.Task] = {}


async def cache_read(key: str, ttl: float) -> tuple[bytes, str, int] | None:
    """cache_get в потоке: чтение кеша не держит цикл событий."""
    return await asyncio.to_thread(cache_get, key, ttl)


async def cache_read_any(key: str) -> tuple[bytes, str, int] | None:
    """Кеш любого возраста (_cache_get_any) в потоке."""
    return await asyncio.to_thread(_cache_get_any, key)


async def cache_write(key: str, body: bytes, content_type: str, status: int = 200) -> None:
    """cache_put в потоке: запись tmp и os.replace не держат цикл событий."""
    await asyncio.to_thread(cache_put, key, body, content_type, status)


def forget_shiki_title(mal_id: int) -> bool:
    """Карточка тайтла с Shikimori (кнопка «Сбросить кеш» в панели Anime Social)."""
    return cache_drop(cache_key("GET", f"{SHIKI_ORIGIN}/api/animes/{mal_id}"))


async def cached_fetch(
    method: str,
    url: str,
    *,
    params: dict | None = None,
    json_body: Any = None,
    ttl: float,
    timeout: float = 15.0,
    headers: dict | None = None,
) -> tuple[bytes, str, int]:
    """Ответ апстрима через кеш: свежий — сразу, иначе один запрос на все одинаковые; при сбое — устаревший кеш.
    Апстрим на паузе (после 429 — любой, после сбоев соединения — каталога) — устаревший кеш или 503. Общая задача
    заводится в цикле событий до первого чтения кеша в потоке: одинаковый запрос не проскочит между чтением и ею."""
    key = cache_key(method, url, params, json_body)

    async def fetch_once():
        """Свежий кеш, иначе апстрим; на паузе и при ошибке — устаревший кеш, если он есть."""
        cached = await cache_read(key, ttl)
        if cached:
            return cached
        parsed = urlparse(url)
        host = parsed.hostname or ""
        catalog_api = host == "graphql.anilist.co" or (
            host == SHIKI_HOST and parsed.path.startswith("/api/")
        ) or (
            host == "old.yummyani.me" and parsed.path == "/api/search"
        )
        stale = await cache_read_any(key)
        try:
            if _paused(host, connect=catalog_api):
                raise HTTPException(503, "upstream temporarily unavailable")
            return await _fetch_uncached(
                method, url, params=params, json_body=json_body, timeout=timeout, headers=headers,
                key=key, stale=stale, catalog_api=catalog_api,
            )
        except HTTPException:
            if stale:
                return stale
            raise

    shared = (key, ttl)  # свой срок свежести — свой запрос: чужой ttl не подменяет
    pending = _pending_fetches.get(shared)
    if pending is None:
        pending = _pending_fetches[shared] = asyncio.create_task(fetch_once())

        def finished(task):
            """Убрать запрос из ожидающих и забрать исключение, чтобы asyncio не писал его в журнал."""
            _pending_fetches.pop(shared, None)
            if not task.cancelled():
                task.exception()  # A disconnected caller must not leave an unhandled task.
        pending.add_done_callback(finished)
    return await asyncio.shield(pending)


async def _fetch_uncached(method, url, *, params, json_body, timeout, headers, key, stale,
                          catalog_api=False):
    """Запрос к апстриму с повторами в пределах бюджета времени; 200 — в кеш (у AniList — без ошибок GraphQL).
    Два сбоя соединения с апстримом каталога — пауза 10 секунд; 429 любого апстрима — пауза по Retry-After и 503 сразу,
    без повтора; попытки кончились — 502, время вышло — 504."""
    attempts = 1 if stale else (2 if catalog_api else 4)
    # Bound upstream I/O independently from the embedded catalog worker queue.
    remaining = min(timeout, 10.0) if catalog_api else timeout * attempts
    if stale:
        remaining = min(remaining, 2.5)
    host = urlparse(url).hostname or ""
    last_exc: Exception | None = None
    for attempt in range(attempts):
        if _paused(host, connect=catalog_api):
            raise HTTPException(503, "upstream temporarily unavailable")
        budget = min(timeout, remaining)
        started = time.monotonic()
        try:
            # request() falls back to the VPN bridge within this budget.
            resp = await asyncio.wait_for(
                http.request(
                    method, url, params=params, json=json_body, headers=headers,
                    timeout=httpx.Timeout(budget, connect=min(budget, 4.0)),
                ),
                timeout=budget,
            )
        except http.NETWORK_ERRORS as exc:
            remaining -= time.monotonic() - started
            last_exc = exc
            if catalog_api and isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout)):
                failures = _upstream_connect_failures.get(host, 0) + 1
                _upstream_connect_failures[host] = failures
                if failures >= 2:
                    _upstream_retry_after[host] = time.monotonic() + 10
                    log.warning("catalog connection failed (%s); retrying after 10s", host)
                    break
            if remaining <= 0:
                raise HTTPException(504, "catalog upstream timed out") from exc
            if attempt < attempts - 1:
                await asyncio.sleep(0.4 + attempt * 0.6)
                continue
            break
        remaining -= time.monotonic() - started
        # An HTTP response proves connectivity, even if this particular query failed.
        _upstream_connect_failures.pop(host, None)
        _upstream_retry_after.pop(host, None)
        if resp.status_code == 429:  # просит подождать: пауза всех его запросов, без повтора
            wait = _retry_after(resp.headers.get("retry-after"))
            _rate_limited[host] = max(_rate_limited.get(host, 0.0), time.monotonic() + wait)
            log.warning("upstream %s answered 429; its requests wait %.0f s", host, wait)
            raise HTTPException(503, "upstream rate limited")
        ct = resp.headers.get("content-type", "application/octet-stream")
        if resp.status_code == 200:
            graphql_errors = False
            if host == "graphql.anilist.co":
                try:
                    graphql_errors = bool(resp.json().get("errors"))
                except (ValueError, AttributeError):
                    graphql_errors = True
            if not graphql_errors:
                await cache_write(key, resp.content, ct, resp.status_code)
            return resp.content, ct, resp.status_code
        if resp.status_code in _RETRY_STATUS_CODES:
            last_exc = HTTPException(resp.status_code, f"upstream status {resp.status_code}")
            if attempt < attempts - 1 and remaining > 0:
                await asyncio.sleep(0.7 + attempt * 1.2)
                continue
            break
        return resp.content, ct, resp.status_code

    raise HTTPException(502, f"proxy upstream: {last_exc or 'retry exhausted'}")


async def shutdown() -> None:
    """Отменить запросы к апстримам, которые ещё идут, и забыть паузы апстримов."""
    pending = list(_pending_fetches.values())
    for task in pending:
        task.cancel()
    await asyncio.gather(*pending, return_exceptions=True)
    _pending_fetches.clear()
    _upstream_retry_after.clear()
    _rate_limited.clear()
    _upstream_connect_failures.clear()
