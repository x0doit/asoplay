"""
Кеш страниц тайтлов: заполнение из каталога и обновление в фоне; хранение — core/modules/title_store.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Отсюда берут данные страница тайтла (core/modules/title_pages.py) и её HTML (title_render.py), а карта сайта
(seo.py) — адреса; имена хранилища (load_cached, store_title, stale, forget, canonical_path, canonical_url,
TTL_FRESH) — тоже отсюда. Кеш заполняет только сервер, из своего каталога: тайтла нет — fetch_and_store берёт его
из Jikan (русские название и описание — с Shikimori), запись устарела (fresh_until, TTL_FRESH) — страница из кеша, а
refresh_later обновляет её в фоне: одна загрузка на тайтл, не больше REFRESH_PER_MINUTE в минуту. Тайтл, открытый в
приложении без полной загрузки страницы (ответ карточки Shikimori зовёт opened), грузится так же, если записи нет или
она устарела, — не больше OPENED_PER_MINUTE таких загрузок в минуту, их доля в общем пределе; иначе он не попал бы в
карту сайта. Каталог недоступен — запись остаётся прежней, попытка — при следующем заходе; Shikimori не ответил —
прежние русские название и описание, а без названия запись живёт RU_RETRY, не неделю. Данные от браузера сюда не
попадают: их читают поисковики и превью ссылок.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import timedelta
from typing import Any

from fastapi import HTTPException

from core.classes import http_cache
from core.classes.http_cache import SHIKI_HEADERS, SHIKI_ORIGIN
from core.classes.jikan import catalog as jikan_catalog
from core.functions.title_text import has_cyrillic, russian_description
from core.modules import title_snapshot
from core.modules.title_store import (  # noqa: F401 — хранилище; снаружи его имена берут через title_cache
    TTL_FRESH, canonical_path, canonical_url, forget, load_cached, stale, store_title)

log = logging.getLogger("asoplay.title_cache")

RU_RETRY = timedelta(minutes=15)  # Shikimori не ответил, а русского названия ещё нет — повтор через столько
REFRESH_PER_MINUTE = 30
OPENED_PER_MINUTE = 10  # загрузок после открытия в приложении за минуту — доля в REFRESH_PER_MINUTE
MISSING_TTL = 86400   # столько секунд помнится ответ каталога «такого тайтла нет»
MISSING_LIMIT = 10000  # не больше стольких номеров; сверх — забывается самый старый

_missing: dict[int, float] = {}  # номер тайтла → до какого времени (monotonic) считать его несуществующим


# ---------- заполнение из каталога ----------
async def _russian(mal_id: int) -> tuple[str, str] | None:
    """Русские название и описание с Shikimori — тем же кешированным запросом, что /shiki/anime/{id}; описание — без
    BB-кодов и только с кириллицей (title_text.russian_description). Чего у Shikimori нет (404 или пусто) — "";
    Shikimori не ответил (сбой, пауза после 429 — тогда кеш отдал устаревший ответ) — None."""
    url = f"{SHIKI_ORIGIN}/api/animes/{mal_id}"
    try:
        content, _, status = await http_cache.cached_fetch("GET", url, ttl=86400, timeout=10, headers=SHIKI_HEADERS)
        fresh = status == 200 and (await http_cache.cache_read(http_cache.cache_key("GET", url), 86400)) is not None
        if status == 404 or fresh:
            card = json.loads(content) if fresh else {}
            return str(card.get("russian") or "").strip(), russian_description(card.get("description"))
    except Exception as exc:  # noqa: BLE001 — без русских текстов страница остаётся с текстами из каталога
        log.info("No Russian title for %s from Shikimori: %s", mal_id, type(exc).__name__)
    return None


async def fetch_and_store(mal_id: int, *, sweep: bool = True) -> dict[str, Any] | None:
    """Взять тайтл из каталога Jikan (русские название и описание — с Shikimori; русского описания нет — описание
    Jikan) и записать в кеш со снимком для каркаса страницы (sweep — как у store_title). None — такого тайтла в MAL нет
    (404); каталог недоступен — HTTPException 503, ответил не тем — 502."""
    content, _, status = await jikan_catalog.fetch(f"anime/{mal_id}/full", timeout=10)
    if status == 404:
        _missing.pop(mal_id, None)
        if len(_missing) >= MISSING_LIMIT:
            _missing.pop(next(iter(_missing)))
        _missing[mal_id] = time.monotonic() + MISSING_TTL
        return None
    if status != 200:
        raise HTTPException(503, "Title catalog unavailable")
    data = json.loads(content).get("data")
    if not isinstance(data, dict) or data.get("mal_id") != mal_id:
        raise HTTPException(502, "Invalid title catalog response")
    ru, fresh_for = await _russian(mal_id), TTL_FRESH
    if ru is None:  # Shikimori не ответил: прежние русские тексты, а нет названия — пусто, но повтор через RU_RETRY
        old = (await asyncio.to_thread(load_cached, mal_id)) or {}
        ru = (old.get("title_ru") or "", old["synopsis"] if has_cyrillic(old.get("synopsis")) else "")
        fresh_for = TTL_FRESH if ru[0] else RU_RETRY
    title_ru, synopsis_ru = ru
    _missing.pop(mal_id, None)
    images = data.get("images") or {}
    jpg = images.get("jpg") or {}
    payload: dict[str, Any] = {
        "mal_id": mal_id,
        "title_ru": title_ru,
        "title_en": data.get("title_english") or data.get("title") or "",
        "title_jp": data.get("title_japanese") or "",
        "synopsis": synopsis_ru or (data.get("synopsis") or "").strip(),
        "poster_url": jpg.get("large_image_url") or jpg.get("image_url") or "",
        "banner_url": jpg.get("large_image_url") or "",
        "year": data.get("year"),
        "kind": (data.get("type") or "").strip(),
        "airing_status": (data.get("status") or "").strip(),
        "episodes_total": data.get("episodes"),
        "score": data.get("score"),
        "genres": [g.get("name") for g in (data.get("genres") or []) if g.get("name")],
        "studios": ", ".join(s.get("name") for s in (data.get("studios") or []) if s.get("name")),
        "snapshot": title_snapshot.from_full(data),  # для каркаса страницы — из того же ответа
    }
    return await asyncio.to_thread(store_title, payload, sweep=sweep, fresh_for=fresh_for)


_loop: asyncio.AbstractEventLoop | None = None  # цикл событий сервера — для refresh_soon из потоков
_refreshing: set[int] = set()       # тайтлы, чья загрузка уже идёт
_refreshed_at: list[float] = []     # когда назначены загрузки последней минуты
_tasks: set[asyncio.Task] = set()   # ссылки на задачи, пока они идут
_opened_at: list[float] = []        # когда открытия в приложении назначили загрузки последней минуты
_checking: set[int] = set()         # тайтлы, чью запись проверяют после открытия


def refresh_later(mal_id: int) -> bool:
    """Устаревшую страницу — обновить из каталога в фоне (из цикла событий). Один тайтл — одна загрузка; больше
    REFRESH_PER_MINUTE за минуту — до следующего захода. True — загрузка назначена."""
    now = time.monotonic()
    while _refreshed_at and now - _refreshed_at[0] >= 60:
        _refreshed_at.pop(0)
    if mal_id in _refreshing or len(_refreshed_at) >= REFRESH_PER_MINUTE:
        return False
    _refreshing.add(mal_id)
    _refreshed_at.append(now)
    task = asyncio.get_running_loop().create_task(_refresh(mal_id))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return True


def bind_loop(loop: asyncio.AbstractEventLoop) -> None:
    """Цикл событий сервера — для refresh_soon (core.py при старте)."""
    global _loop
    _loop = loop


def refresh_soon(mal_id: int) -> None:
    """refresh_later из потока обработчика — через пару секунд: действие, которое спросило о тайтле (досмотр
    серии), к тому времени уже зафиксировано, и проверка досмотра после загрузки его увидит."""
    loop = _loop
    if loop is not None and not loop.is_closed():
        loop.call_soon_threadsafe(loop.call_later, 2.0, refresh_later, mal_id)


async def _refresh(mal_id: int) -> None:
    """Фоновая загрузка тайтла; каталог недоступен или ответил не тем — прежняя запись остаётся."""
    try:
        await fetch_and_store(mal_id)
    except Exception as exc:  # noqa: BLE001 — страница остаётся прежней, попытка — при следующем заходе
        log.info("Title page %s kept as it was: catalog refresh failed (%s)", mal_id, exc)
    finally:
        _refreshing.discard(mal_id)


def known_missing(mal_id: int) -> bool:
    """Каталог за последние сутки ответил 404 на этот номер. Сбой или таймаут сюда не попадают."""
    until = _missing.get(mal_id)
    if until is not None and time.monotonic() >= until:
        del _missing[mal_id]
        return False
    return until is not None


# ---------- тайтл открыт в приложении ----------
def _opened_full() -> bool:
    """Доля открытий за последнюю минуту выбрана."""
    now = time.monotonic()
    while _opened_at and now - _opened_at[0] >= 60:
        _opened_at.pop(0)
    return len(_opened_at) >= OPENED_PER_MINUTE


def opened(mal_id: int) -> None:
    """Тайтл открыли в приложении (из цикла событий; маршрут не ждёт): записи кеша нет или она устарела — загрузка в
    фоне через refresh_later. Тайтл уже грузится или проверяется, проверок уже OPENED_PER_MINUTE или доля минуты
    выбрана — ничего, ни чтения базы: следующее открытие попробует снова."""
    if mal_id in _refreshing or mal_id in _checking or len(_checking) >= OPENED_PER_MINUTE or _opened_full():
        return
    _checking.add(mal_id)
    task = asyncio.get_running_loop().create_task(_check_opened(mal_id))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def _check_opened(mal_id: int) -> None:
    """Запись открытого тайтла: нет её или устарела — refresh_later; долю тратит только назначенная загрузка (общий
    предел полон — нет). База недоступна — строка INFO, попытка при следующем открытии."""
    try:
        info = await asyncio.to_thread(load_cached, mal_id)
        if (info is None or stale(info)) and not _opened_full() and refresh_later(mal_id):
            _opened_at.append(time.monotonic())
    except Exception as exc:  # noqa: BLE001 — ответ карточки от кеша страниц не зависит
        log.info("Title page %s not checked after an open: %s", mal_id, type(exc).__name__)
    finally:
        _checking.discard(mal_id)


# ---------- для панели Anime Social ----------
async def lookup(mal_id: int) -> dict[str, Any] | None:
    """Тайтл из кеша страниц, а нет его там — из каталога (заодно в кеш). None — такого тайтла в MAL нет;
    каталог недоступен — HTTPException 503."""
    info = await asyncio.to_thread(load_cached, mal_id)
    return info if info is not None else await fetch_and_store(mal_id)
