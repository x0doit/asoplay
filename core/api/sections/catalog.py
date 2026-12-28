"""
Маршруты каталога и прокси: Shikimori (карточка, пачка, поиск по-русски — core/functions/catalog_ru.py, с запасным
поиском old.yummyani), встроенный Jikan и AniList. Присланный текст сервер не переводит: прокси перевода здесь нет.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Ответы апстримов идут через кеш на диске (core/classes/http_cache.py, cached_fetch — через модуль). Тайтлы, скрытые
в панели Anime Social по жалобе правообладателя, не находятся и поиском (catalog_ru). Картинки /proxy/img —
в core/api/sections/images.py. Заявленный краулер получает 403 до обработчика (З22.1, core/functions/crawlers.py):
robots.txt эти пути закрывает, а каждый его запрос — запрос нашего адреса к Shikimori, Jikan и AniList с их пределами.
Карточку Shikimori страница берёт, когда открывает тайтл (и для слайдов главной), а при наведении на карточку тайтла
нет: её ответ 200 зовёт title_opened — его подключает lifecycle.py, и title_cache.opened ставит страницу тайтла в кеш
страниц, а значит, и в карту сайта, если записи нет или она устарела.
"""
from __future__ import annotations

import json
from collections.abc import Callable

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response

from core.classes import http_cache
from core.classes.http_cache import SHIKI_HEADERS, SHIKI_ORIGIN
from core.classes.jikan import catalog as jikan_catalog
from core.functions import catalog_ru, crawlers

router = APIRouter(dependencies=[Depends(crawlers.refuse)])
STALE_MAX_AGE = 300  # карточку, отданную устаревшей, браузер держит столько секунд
title_opened: Callable[[int], None] | None = None  # тайтл открыт в приложении; подключает lifecycle.py

@router.get("/shiki/anime/{mal_id}")
async def shiki_anime(mal_id: int):
    """Карточка тайтла с Shikimori по id MAL, кеш на сутки; ошибка апстрима — с его кодом. Отдана устаревшая (сбой,
    пауза после 429) — браузер держит её STALE_MAX_AGE, а не сутки. Ответ 200 — тайтл открыт в приложении:
    title_opened только назначает проверку его записи в кеше страниц, ответ её не ждёт."""
    url = f"{SHIKI_ORIGIN}/api/animes/{mal_id}"
    content, ct, status = await http_cache.cached_fetch(
        "GET", url, ttl=86400, timeout=10, headers=SHIKI_HEADERS
    )
    if status != 200:
        raise HTTPException(status, "shiki upstream")
    if title_opened is not None:
        title_opened(mal_id)
    fresh = (await http_cache.cache_read(http_cache.cache_key("GET", url), 86400)) is not None
    return Response(content=content, media_type=ct,
                    headers={"Cache-Control": f"public, max-age={86400 if fresh else STALE_MAX_AGE}"})


@router.get("/shiki/batch")
async def shiki_batch(ids: str = Query(..., description="comma-separated MAL ids")):
    """Русские названия и картинки с Shikimori для пачки id MAL (до 50); при сбое — пустой ответ."""
    id_list = [i.strip() for i in ids.split(",") if i.strip().isdigit()][:50]
    if not id_list:
        return {}
    sorted_ids = ",".join(sorted(id_list))
    try:
        content, ct, status = await http_cache.cached_fetch(
            "GET",
            f"{SHIKI_ORIGIN}/api/animes",
            params={"ids": sorted_ids, "limit": 50},
            ttl=86400,
            timeout=12,
            headers=SHIKI_HEADERS,
        )
    except HTTPException:
        return {}
    if status != 200:
        return {}
    try:
        items = json.loads(content.decode("utf-8")) or []
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {}
    return {
        str(x["id"]): {
            "russian": x.get("russian"),
            "name": x.get("name"),
            "image": x.get("image", {}),
        }
        for x in items
        if "id" in x
    }


@router.get("/shiki/search")
async def shiki_search(
    q: str = Query(..., min_length=1),
    limit: int = Query(default=24, ge=1, le=50),
    page: int = Query(default=1, ge=1, le=50),
    kind: str = Query(default="", alias="type", max_length=20),
    status: str = Query(default="", max_length=20),
    from_year: int | None = Query(default=None, ge=1900, le=2100),
    to_year: int | None = Query(default=None, ge=1900, le=2100),
    genres: str = Query(default="", max_length=200, pattern=r"^(?:[1-9][0-9]{0,3}(?:,[1-9][0-9]{0,3})*)?$"),
    genres_all: bool = False,
    order_by: str = Query(default="", max_length=20),
    sort: str = Query(default="", max_length=4),
):
    """Поиск по-русски с фильтрами и сортировкой каталога (core/functions/catalog_ru.py): кириллицу Jikan на MAL не
    находит, её фронтенд гонит сюда. Жанры — id через запятую, только цифры ASCII (иначе 422), не больше 20 (иначе 400,
    как в ветке латиницы)."""
    ids = [int(g) for g in genres.split(",")] if genres else []
    if len(ids) > 20:
        raise HTTPException(400, "Invalid catalog filter")
    return await catalog_ru.search(q, page, limit, kind=kind, status=status, from_year=from_year, to_year=to_year,
                                   genres=ids, genres_all=genres_all, order=order_by, sort=sort)


@router.get("/proxy/jikan/{path:path}")
async def proxy_jikan(path: str, request: Request):
    """Встроенный каталог Jikan как есть; случайный тайтл и ошибки браузер не кеширует."""
    content, ct, status = await jikan_catalog.fetch(path, dict(request.query_params))
    return Response(content=content, status_code=status, media_type=ct,
                    headers={"Cache-Control": "no-store" if path == "random/anime" or status != 200 else "public, max-age=300"})


@router.post("/proxy/anilist")
async def proxy_anilist(request: Request):
    """Запрос GraphQL к AniList через кеш на 10 минут; тело не JSON — 400."""
    try:
        body = await request.json()
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(400, "anilist: bad json body")
    content, ct, status = await http_cache.cached_fetch(
        "POST", "https://graphql.anilist.co", json_body=body, ttl=600
    )
    return Response(content=content, status_code=status, media_type=ct)
