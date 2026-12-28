"""
Страницы MAL для встроенного каталога: страница качается под общим лимитом MAL и разбирается PHP-парсером, разобранные
страницы — в кеше на диске, одинаковые запросы ждут одну задачу, после 403 и 429 — пауза, сброс кеша тайтла для панели.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запрос сюда приходит уже проверенным (core/classes/jikan/params.py). Страница MAL качается под общим лимитом MAL
(core/classes/http.py) и разбирается PHP-парсером (core/classes/jikan/php_bridge.py, через модуль). При сбое MAL
отдаётся устаревший кеш. Ответы в формате Jikan, фильтры и нарезка на страницы — core/classes/jikan/catalog.py: имена
отсюда берут через него (jikan_catalog.TOO_LARGE, forget_title), его shutdown гасит и здешние запросы.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from contextvars import ContextVar
from urllib.parse import urlparse

import httpx
from fastapi import HTTPException

from core.classes import http, http_cache
from core.classes.jikan import php_bridge

_VERSION = "embedded-jikan-5-v1"
TOO_LARGE = "Catalog response too large"  # 502: страница MAL больше 10 МБ — наполнение (image_titles) берёт её за ответ
# Страницы списков тайтлов MAL с DEEP_PAGE-й живут DEEP_TTL: глубина по популярности и оценке за часы почти не меняется,
# а глубокая страница каталога читает список с первой страницы MAL (core/classes/jikan/catalog.py)
DEEP_PAGE = 3
DEEP_TTL = 6 * 3600
STALE_TTL = 86400 * 7  # устаревший кеш: запасной ответ при сбое MAL и ответ «только из кеша»
_pending: dict[str, asyncio.Task] = {}
_network = asyncio.Semaphore(2)
_retry_after = 0.0
# Только кеш на диске (catalog.ready — разметка HTML-страниц): ни сети, ни ожидания чужих запросов, ни новых задач
CACHE_ONLY: ContextVar[bool] = ContextVar("jikan_cache_only", default=False)


class NotCached(Exception):
    """Страницы MAL нет в кеше на диске (режим CACHE_ONLY)."""


async def shutdown() -> None:
    """Отменить запросы к MAL, которые ещё идут, и дождаться их."""
    tasks = list(_pending.values())
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    _pending.clear()


async def _fetch_native(path: str, params: dict) -> dict:
    """Страница MAL через парсер: bridge.php описывает запрос (только https://myanimelist.net), страница качается
    под общим лимитом MAL, bridge.php разбирает HTML. После 403 или 429 — 30 секунд без новых запросов."""
    global _retry_after
    description = await php_bridge.call({"mode": "describe", "path": path, "params": params})
    url = description["url"]
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.netloc != "myanimelist.net":
        raise HTTPException(502, "Invalid parser request URL")
    async with _network:
        await http.MAL_LIMIT.wait()
        if time.monotonic() < _retry_after:
            raise HTTPException(503, "MyAnimeList rate limit; retry shortly")
        try:
            response = await http.request("GET", url, timeout=httpx.Timeout(12, connect=4),
                                             headers={"User-Agent": "AsoPlay/1.0 (Jikan/5.0)"})
        except http.NETWORK_ERRORS as exc:  # http.request перебрасывает сбой последнего маршрута: не только httpx
            raise HTTPException(502, "MyAnimeList connection failed") from exc
        empty_page = response.status_code == 404 and (path == "anime" or path.endswith("/episodes"))
        if response.status_code == 404 and not empty_page:
            raise HTTPException(404, "Anime not found")
        if response.status_code in (403, 429):
            _retry_after = time.monotonic() + 30
        if response.status_code != 200 and not empty_page:
            raise HTTPException(503, "MyAnimeList temporarily unavailable")
        if len(response.content) > 10_000_000:
            raise HTTPException(502, TOO_LARGE)
        result = await php_bridge.call({"mode": "parse", "path": path, "params": params,
                                        "html": response.text, "status": response.status_code})
        result["page_size"] = description["page_size"]
        return result


async def _native(path: str, params: dict) -> dict:
    """Разобранная страница MAL из кеша на диске или новым запросом. Кеш: карточка — час, жанры — сутки, страницы
    списков тайтлов с DEEP_PAGE-й — 6 часов, остальное — 15 минут. Одинаковые запросы ждут одну задачу (не больше 64
    сразу); при сбое 5xx — устаревший кеш до 7 дней. В режиме CACHE_ONLY — только кеш до 7 дней, нет — NotCached."""
    key = http_cache.cache_key("PARSE", f"{_VERSION}/{path}", params)
    if CACHE_ONLY.get():
        kept = await http_cache.cache_read(key, STALE_TTL)
        if not kept:
            raise NotCached(path)
        return json.loads(kept[0])
    ttl = 3600 if re.fullmatch(r"anime/\d+(?:/full)?", path) else 900
    if path == "genres/anime":
        ttl = 86400
    elif path in ("anime", "top/anime") and int(params.get("page") or 1) >= DEEP_PAGE:
        ttl = DEEP_TTL
    cached = await http_cache.cache_read(key, ttl)
    if cached:
        return json.loads(cached[0])
    task = _pending.get(key)
    if task is None:
        if len(_pending) >= 64:
            raise HTTPException(503, "Catalog request queue is busy")
        async def load():
            """Запрос с таймаутом 30 секунд и запись в кеш; при сбое 5xx — устаревший кеш, если он есть."""
            try:
                try:
                    result = await asyncio.wait_for(_fetch_native(path, params), 30)
                except asyncio.TimeoutError as exc:
                    raise HTTPException(504, "Catalog worker timed out") from exc
                await http_cache.cache_write(key, json.dumps(result).encode(), "application/json")
                return result
            except HTTPException as exc:
                stale = await http_cache.cache_read(key, STALE_TTL)
                if stale and exc.status_code >= 500:
                    return json.loads(stale[0])
                raise
        task = asyncio.create_task(load())
        _pending[key] = task
        def finished(done):
            """Задача закончилась: убрать из ожидающих и забрать исключение, чтобы asyncio не писал его в журнал."""
            _pending.pop(key, None)
            if not done.cancelled():
                done.exception()
        task.add_done_callback(finished)
    return await asyncio.shield(task)


def forget_title(mal_id: int) -> int:
    """Удалить с диска кеш карточки тайтла, его персонажей, рекомендаций и списка серий (кнопка «Сбросить кеш»
    в панели Anime Social). Сколько записей было."""
    keys = [http_cache.cache_key("PARSE", f"{_VERSION}/anime/{mal_id}/{part}", {})
            for part in ("full", "characters", "recommendations")]
    keys += [http_cache.cache_key("PARSE", f"{_VERSION}/anime/{mal_id}/episodes", {"page": n}) for n in range(1, 21)]
    return sum(http_cache.cache_drop(key) for key in keys)
