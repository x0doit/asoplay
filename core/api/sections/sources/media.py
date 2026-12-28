"""
Раздел /src/…: озвучки серии и видео.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/api/sections/sources: вход (__init__.py) подключает части по порядку. Озвучки — одна на имя и вид
(озвучка или субтитры), с лучшим плеером из тех, что сыграют серию, VK — последними; их имена пополняют реестр для
выбора любимой (core/functions/dub_names.py). Кадр CVH без видео серии (core/modules/player/cvh_check.py) уступает
следующему плееру озвучки — и в списке озвучек, и в видео по её ключу. Видео проходят фильтр неиграбельных плееров
и рекламы (core/functions/source_filters.py).
"""
from __future__ import annotations

import asyncio
import logging
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException

from core.functions import dub_names, native_sources, site_settings, source_filters, source_routing as routing, sources
from core.functions.player_hosts import is_disabled_player_url, is_retired_player_url
from core.modules.player import cvh_check

log = logging.getLogger("asoplay")  # тот же журнал, что у core.py до деления

router = APIRouter()


def _player_page(url: str) -> bool:
    """Страница плеера: http(s) с путём. Корень сайта — заглушка источника, а не плеер: у sameband (anicli-api 0.8.6)
    это «https://sameband.studio»; его видео — из get_videos. Битый адрес — тоже не плеер."""
    if not url.startswith("http"):
        return False
    try:
        return urlsplit(url).path not in ("", "/")
    except ValueError:
        return False


async def _cvh_or_next(key: str, source: str, vids: list[dict]) -> list[dict]:
    """Видео озвучки по ключу key как есть; кадр CVH без видео серии (cvh_check.has_video) — видео следующего плеера
    той же озвучки (sources.next_of, ключ ему — тут же), а других нет — пусто: кадр показал бы «Видео не найдено»."""
    frame = next((video for video in vids if video.get("type") == "iframe"), None)
    if frame is None or not cvh_check.is_cvh_frame(frame.get("url") or "") or await cvh_check.has_video(frame["url"]):
        return vids
    for player in sources.next_of(key):
        try:
            found = await videos(sources.put(player), source)
        except HTTPException:
            continue  # источник отказал — следующий
        if found:
            return found
    return []


@router.get("/src/dubs")
async def dubs_for_episode(key: str, source: str = "anilibria"):
    """Озвучки серии по её ключу: одна на имя и вид, с лучшим плеером из тех, что сыграют серию (CVH без видео серии
    — следующий плеер озвучки, нет его — озвучки нет), VK — последними."""
    sources.request_title.set(sources.title_of(key))  # тайтл ключа — для счёта ошибок разбора
    if source in sources.NATIVE_SOURCES:
        found = await sources.guard_source(
            source,
            "dubs",
            native_sources.native_dubs(source, key, cvh_check.first_playable),
            timeout=12.0,
        )
        dub_names.note(found)
        return found

    episode = sources.get(key)

    def run_dubs(route):
        """Озвучки серии у источника по маршруту route."""
        found = routing.on_route(source, episode, route)
        return sources.call(getattr(found, "a_get_sources", None) or found.get_sources)

    try:
        sources_list = await routing.source_call(source, "dubs", run_dubs, timeout=12.0)
    except HTTPException:
        raise
    except Exception as exc:
        log.exception("sources failed")
        raise HTTPException(502, "sources_failed") from exc  # подробность — в журнале

    groups: dict[tuple[str, str], list] = {}
    for s in sources_list:
        url = getattr(s, "url", None) or ""
        if source_filters.unplayable_player_url(url):
            continue
        name = getattr(s, "title", None) or getattr(s, "name", None) or "—"
        norm = source_filters.norm_dub_name(name)
        if not norm:
            continue
        kind = "sub" if "субтитры" in name.lower() or "sub" in name.lower() else "voice"
        groups.setdefault((norm, kind), []).append((url, s))
    chosen = await source_filters.choose_players(groups, cvh_check.first_playable)
    found = []
    for (norm, kind), _score, (url, s), later in chosen:
        name = getattr(s, "title", None) or getattr(s, "name", None) or "—"
        dub_key = sources.put(s)
        if cvh_check.is_cvh_frame(url):  # CVH может перестать играть серию — за ним следующие плееры озвучки
            sources.link_next(dub_key, [other for _other_url, other in later])
        found.append({"name": name.strip(), "norm": norm, "kind": kind, "key": dub_key})
    dub_names.note(found)
    return found


@router.get("/src/videos")
async def videos(key: str, source: str = "anilibria"):
    """Видео по ключу озвучки или серии: фрейм плеера, файлы и потоки — сначала m3u8 и лучшее качество; всё —
    через фильтр неиграбельных плееров и рекламы. Кадр CVH без видео серии — видео следующего плеера озвучки.
    Ключ не озвучки и не серии (поиск, родной источник при другом source) — 400 wrong_source_key до источника."""
    sources.request_title.set(sources.title_of(key))
    if source in sources.NATIVE_SOURCES:
        vids = await sources.guard_source(
            source,
            "videos",
            native_sources.native_videos(source, key),
            timeout=15.0,
        )
        return await _cvh_or_next(key, source, await source_filters.filter_source_videos(vids))

    obj = sources.get(key)
    if hasattr(obj, "get_videos") or hasattr(obj, "a_get_videos"):
        name = getattr(obj, "title", None) or getattr(obj, "name", None)
        iframe_url = getattr(obj, "url", None) or ""
        if source_filters.unplayable_player_url(iframe_url):
            return []

        if _player_page(iframe_url):
            return await _cvh_or_next(key, source, await source_filters.filter_source_videos([{
                "url": iframe_url, "quality": None, "type": "iframe",
                "headers": {}, "source_name": name,
            }]))

        out: list[dict] = []

        def run_videos(route):
            """Видео озвучки у источника по маршруту route."""
            found = routing.on_route(source, obj, route)
            return sources.call(getattr(found, "a_get_videos", None) or found.get_videos)

        try:
            vids = await routing.source_call(source, "videos", run_videos, timeout=15.0)
            for v in vids:
                url = getattr(v, "url", None) or str(v)
                if not url:
                    continue
                out.append({
                    "url": url, "quality": getattr(v, "quality", None),
                    "type": getattr(v, "type", None) or ("m3u8" if ".m3u8" in url else "mp4"),
                    "headers": getattr(v, "headers", None) or {},
                    "source_name": name,
                })
        except Exception as exc:
            log.debug("videos extract failed: %s", exc)
        return await source_filters.filter_source_videos(out)

    # Legacy branch — extractor gave us an Episode, we'd enumerate sources × videos.
    episode = obj
    if not (hasattr(episode, "get_sources") or hasattr(episode, "a_get_sources")):
        # Без трассы в журнале и без счёта сбоя источнику: ключ просто не тот
        raise HTTPException(400, "wrong_source_key")

    def run_video_sources(route):
        """Озвучки серии у источника по маршруту route — для старой ветки «серия → все видео»."""
        found = routing.on_route(source, episode, route)
        return sources.call(getattr(found, "a_get_sources", None) or found.get_sources)

    try:
        sources_list = await routing.source_call(source, "video sources", run_video_sources, timeout=12.0)

        sem = asyncio.Semaphore(8)

        async def fetch_one(s):
            """Видео одной озвучки за 8 секунд; выключенный плеер, снятый хост (их видео и не спрашиваются) или
            ошибка — пусто."""
            player_url = getattr(s, "url", None) or ""
            if (is_disabled_player_url(player_url) or is_retired_player_url(player_url)
                    or site_settings.player_off(player_url)):
                return []
            async with sem:
                try:
                    get_videos = getattr(s, "a_get_videos", None) or s.get_videos
                    vids = await asyncio.wait_for(sources.call(get_videos), timeout=8.0)
                except Exception as exc:
                    log.debug("source videos skipped: %s", exc)
                    return []
                out = []
                name = getattr(s, "title", None) or getattr(s, "name", None)
                for v in vids:
                    url = getattr(v, "url", None) or str(v)
                    if not url:
                        continue
                    quality = getattr(v, "quality", None)
                    vtype = getattr(v, "type", None) or ("m3u8" if ".m3u8" in url else "mp4")
                    headers = getattr(v, "headers", None) or {}
                    out.append({"url": url, "quality": quality, "type": vtype,
                                "headers": headers, "source_name": name})
                return out

        grouped = await sources.guard_source(
            source,
            "videos",
            asyncio.gather(*[fetch_one(s) for s in sources_list], return_exceptions=True),
            timeout=15.0,
        )
        all_videos: list[dict] = []
        for g in grouped:
            if isinstance(g, list):
                all_videos.extend(g)
    except HTTPException:
        raise
    except Exception as exc:
        log.exception("videos failed")
        raise HTTPException(502, "videos_failed") from exc  # подробность — в журнале

    def score(v):
        """Порядок видео: m3u8 раньше mp4, затем по качеству."""
        q = v.get("quality") or 0
        try:
            q = int(str(q).replace("p", ""))
        except ValueError:
            q = 0
        return (1 if v["type"] == "m3u8" else 0, q)

    all_videos.sort(key=score, reverse=True)
    return await source_filters.filter_source_videos(all_videos)
