"""
Раздел /src/…: поиск тайтла у источника и его серии.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/api/sections/sources: вход (__init__.py) подключает части по порядку. Ответы — списки с ключами найденного:
по ключу результата поиска берутся серии, по ключу серии — озвучки (media.py).
"""
from __future__ import annotations

import logging
import time

import httpx
from fastapi import APIRouter, HTTPException, Query

from core.functions import (
    episode_lists, native_sources, site_settings, source_episodes, source_filters, source_health,
    source_routing as routing, sources, title_parts,
)

log = logging.getLogger("asoplay")  # тот же журнал, что у core.py до деления

router = APIRouter()


@router.get("/src/search")
async def search(
    q: str = Query(..., min_length=1),
    source: str = "anilibria",
    year: int | None = None,
    mal_id: int | None = None,
):
    """Тайтл у источника: до 20 результатов с ключами, годом и mal_id, на год ±1; склеенные части тайтла MAL
    (title_parts) — первым результатом. Тайтл скрыт панелью — 451, источник выключен или упал — пустой список."""
    if mal_id and site_settings.hidden(mal_id):
        # Скрыт из панели Anime Social по жалобе правообладателя — видео не ищем
        raise HTTPException(451, "unavailable")
    if not site_settings.source_enabled(source):
        return []
    # Тайтл запроса: найденное запомнит его, и ошибки разбора источнику засчитаются по тайтлу
    sources.request_title.set(f"mal:{mal_id}" if mal_id else f"q:{q.strip().casefold()}")
    started = time.monotonic()
    if source in sources.NATIVE_SOURCES:
        try:
            results = await routing.source_call(
                source,
                "search",
                lambda route: native_sources.native_search(source, q, mal_id=mal_id, route=route),
                timeout=10.0,
            )
        except Exception as exc:
            log.info("search failed on %s: %s (returning empty)", source, exc)
            return []
        return await _with_parts(source, results, mal_id, year, started)

    sources.get_extractor(source)

    def run_search(route):
        """Поиск у источника по маршруту route."""
        ext = routing.extractor(source, route)
        # The async API can be cancelled when a route runs out of time; a thread cannot.
        return sources.call(getattr(ext, "a_search", None) or ext.search, q)

    try:
        results = await routing.source_call(source, "search", run_search, timeout=10.0)
    except Exception as exc:
        # Скрейперы anicli-api регулярно падают: у них сайт-цель или блокирует
        # запрос, или сменил вёрстку, или rate-limit'ит. Плеер перебирает
        # источники в цепочку и уже обрабатывает «пусто» как «иду дальше» — ему
        # не нужен 502. Возвращаем [] вместо throw, чтобы browser-консоль не
        # пестрила красным. Причину по-прежнему видно в server-логе.
        log.info("search failed on %s: %s (returning empty)", source, exc)
        return []

    out = []
    for r in results[:20]:
        title = getattr(r, "title", None) or getattr(r, "name", None) or str(r)
        thumb = getattr(r, "thumbnail", None) or getattr(r, "poster", None) or getattr(r, "image", None)
        url = getattr(r, "url", None)

        item_year = None
        mal_id_hit = None
        raw_data = getattr(r, "data", None)
        if isinstance(raw_data, dict):
            for k in ("year", "release_year", "releasedOn"):
                v = raw_data.get(k)
                if v:
                    try:
                        item_year = int(str(v)[:4])
                        break
                    except (TypeError, ValueError):
                        pass
            ri = raw_data.get("remote_ids")
            if isinstance(ri, dict):
                mal_id_hit = ri.get("myanimelist_id") or ri.get("mal_id")
                try:
                    mal_id_hit = int(mal_id_hit) if mal_id_hit else None
                except (TypeError, ValueError):
                    mal_id_hit = None
        if item_year is None:
            for attr in ("year", "release_year"):
                v = getattr(r, attr, None)
                if v:
                    try:
                        item_year = int(str(v)[:4])
                        break
                    except (TypeError, ValueError):
                        pass

        out.append({
            "title": title,
            "title_en": getattr(r, "title_english", None) or getattr(r, "alt_title", None),
            "thumbnail": thumb,
            "url": url,
            "year": item_year,
            "key": sources.put(r),
            "source": source,
            "mal_id": mal_id_hit,
        })
    return await _with_parts(source, out, mal_id, year, started)


async def _with_parts(source: str, results: list[dict], mal_id: int | None, year: int | None, started: float):
    """Результаты на год ±1 (filter_by_year), склеенные части тайтла MAL (title_parts) — первыми."""
    joined = await title_parts.joined(source, results, mal_id, year, started)
    return source_filters.filter_by_year([joined, *results] if joined else results, year)


@router.get("/src/episodes")
async def episodes(key: str, source: str = "anilibria"):
    """Серии тайтла по ключу результата поиска: номер, название и ключ серии. Свой источник: остывает — 503, как у
    всех шагов; список видео тайтла — общий на всех, кто открыл тайтл за 2 минуты (episode_lists), ключи серий — свои
    у каждого запроса. Библиотека вернула None вместо тайтла — 502 source_gave_no_anime, свой источник ответил не
    200 — 502 episodes_failed; оба раза одна строка WARNING. Ключ склеенных частей тайтла — их серии подряд
    (title_parts), без запроса к источнику."""
    sources.request_title.set(sources.title_of(key))
    joined = title_parts.episodes(source, key)
    if joined is not None:
        return joined
    if source in sources.NATIVE_SOURCES:
        if not source_health.is_available(source):  # общий список не обходит остывание источника
            raise sources._source_unavailable(source)
        anime_id = native_sources.title_id(source, key)

        def fetch():
            """Список видео тайтла у источника — один запрос на всех, кто его ждёт; засчитывается источнику."""
            return routing.source_call(source, "episodes",
                                       lambda route: native_sources.episode_videos(source, anime_id, route),
                                       timeout=12.0)

        try:
            videos = await episode_lists.shared(source, anime_id, fetch)
        except httpx.HTTPStatusError as exc:  # сбой уже засчитан источнику, страница возьмёт следующий
            log.warning("episodes failed: %s (title %s)", exc, sources.request_title.get())
            raise HTTPException(502, "episodes_failed") from exc
        return native_sources.episodes_from(source, videos)

    search_result = sources.get(key)

    async def run_episodes(route):
        """Тайтл и его серии у источника по маршруту route."""
        found = routing.on_route(source, search_result, route)
        get_anime = getattr(found, "a_get_anime", None) or found.get_anime
        anime = await sources.call(get_anime)
        if anime is None:  # у основы Search в anicli-api 0.8.6 a_get_anime — pass: скрейпер без своего отдаёт None
            raise source_health.SourceEmpty(f"{source}: no anime for the key")
        if source == "yummy_anime":  # библиотека роняет весь список на одной дробной серии
            return await source_episodes.yummy_anime(anime)
        get_eps = getattr(anime, "a_get_episodes", None) or anime.get_episodes
        return await sources.call(get_eps)

    try:
        episodes_list = await routing.source_call(source, "episodes", run_episodes, timeout=24.0)
    except HTTPException:
        raise
    except source_health.SourceEmpty as exc:
        log.warning("episodes failed: %s (title %s)", exc, sources.request_title.get())
        raise HTTPException(502, "source_gave_no_anime") from exc
    except Exception as exc:
        log.exception("episodes failed")
        raise HTTPException(502, "episodes_failed") from exc  # подробность — в журнале

    out = []
    for idx, e in enumerate(episodes_list):
        num = getattr(e, "num", None) or getattr(e, "number", None) or idx + 1
        title = getattr(e, "title", None) or getattr(e, "name", None) or f"Эпизод {num}"
        out.append({"num": num, "title": title, "key": sources.put(e)})
    return out
