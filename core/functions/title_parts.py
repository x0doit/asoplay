"""
Части тайтла: один тайтл MAL лежит у источника двумя тайтлами и больше — их серии идут подряд одним списком.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

/src/search (core/api/sections/sources/search.py): два результата источника и больше с MAL запроса — части, по году,
при равном — по id тайтла у источника. Склейка — когда сумма последних номеров частей равна числу серий карточки MAL
(той же карточки каталога, что у страницы); номер, у которого ни одно видео не сыграть, в части не считается; правило
по номерам и длинам видео — core/functions/part_videos.py. Склеенный результат идёт первым, с годом части, ближайшим
к году запроса, и ключом на склеенный список (Joined): /src/episodes отдаёт его серии с новой нумерацией (у второй
части серия 1 — следующая за последней первой), под ключами серий — отобранные видео, их же видит /src/dubs. Списки
видео частей — общие на 2 минуты (core/functions/episode_lists.py). Проверка — не дольше JOIN_TIMEOUT и не позже
ANSWER_BY от начала поиска; не успела или сбой — результаты как были.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException

from core.classes.jikan import catalog as jikan_catalog
from core.functions import (
    episode_lists, native_sources, part_videos, source_episodes, source_routing as routing, sources,
)

log = logging.getLogger("asoplay.sources")

JOIN_TIMEOUT = 4.0  # проверка склейки в поиске, секунд
ANSWER_BY = 10.0  # проверка кончается не позже стольких секунд от начала поиска: страница ждёт его ответа 12 с


@dataclass(frozen=True)
class Joined:
    """Склеенный результат поиска: источник и серии частей подряд — (номер, то, что ляжет под ключ серии)."""
    source: str
    episodes: tuple[tuple[int, Any], ...]


async def _oldyummy(key: str):
    """Номера части oldyummy и сборщик её серии; список видео — общий с /src/episodes (episode_lists)."""
    anime_id = native_sources.title_id("oldyummy", key)
    def fetch():
        """Список видео части у источника — как у /src/episodes; засчитывается источнику."""
        return routing.source_call("oldyummy", "episodes",
                                   lambda route: native_sources.episode_videos("oldyummy", anime_id, route),
                                   timeout=12.0)

    raw = await episode_lists.shared("oldyummy", anime_id, fetch)
    return native_sources.numbered(raw), lambda num, videos: native_sources.episode("oldyummy", videos)


async def _yummy_anime(key: str):
    """Номера части yummy_anime и сборщик её серии; сырой список видео — общий на 2 минуты (episode_lists)."""
    found = sources.get(key)
    anime_id = found.data["anime_id"]

    async def run(route: str) -> list[dict]:
        """Сырой список видео части по маршруту route."""
        return await source_episodes.raw_videos(await routing.on_route("yummy_anime", found, route).a_get_anime())

    raw = await episode_lists.shared("yummy_anime", anime_id, lambda: routing.source_call(
        "yummy_anime", "episodes", run, timeout=12.0))
    anime = await found.a_get_anime()
    return source_episodes.numbered(anime_id, raw), lambda num, videos: source_episodes.episode(anime, num, videos)


LOADERS = {"oldyummy": _oldyummy, "yummy_anime": _yummy_anime}  # у этих источников в списке видео есть длины


async def mal_episodes(mal_id: int) -> int:
    """Число серий карточки MAL — той же карточки каталога, что у страницы; нет его — 0."""
    content, _, status = await jikan_catalog.fetch(f"anime/{mal_id}/full", timeout=JOIN_TIMEOUT)
    count = ((json.loads(content).get("data") or {}) if status == 200 else {}).get("episodes")
    return count if isinstance(count, int) and not isinstance(count, bool) and count > 0 else 0


def _year(result: dict) -> int:
    """Год результата поиска числом; нет его — 0."""
    try:
        return int(str(result.get("year") or 0)[:4])
    except (TypeError, ValueError):
        return 0


async def _joined(source: str, same: list[dict], mal_id: int, year: int | None) -> dict | None:
    """Склеенный результат из результатов same одного MAL или None (join)."""
    def title_id(result: dict) -> int:
        """Id тайтла части у источника."""
        obj = sources.get(result["key"])
        return int(obj["anime_id"] if source == "oldyummy" else obj.data["anime_id"])

    parts = sorted(same, key=lambda result: (_year(result) or 9999, title_id(result)))
    count, *loaded = await asyncio.gather(mal_episodes(mal_id), *(LOADERS[source](r["key"]) for r in parts))
    episodes = part_videos.join([sorted(numbers, key=lambda pair: pair[0]) for numbers, _make in loaded], count)
    if episodes is None:
        return None
    makers = [make for _numbers, make in loaded]
    key = sources.put(Joined(source, tuple((num, makers[index](num, videos)) for num, index, videos in episodes)))
    years = [_year(result) for result in parts if _year(result)]
    best_year = min(years, key=lambda y: abs(y - year)) if year and years else parts[0].get("year")
    log.info("title parts: mal %s at %s, %s parts joined into %s episodes", mal_id, source, len(parts), len(episodes))
    return {**parts[0], "key": key, "year": best_year, "parts": len(parts)}


async def joined(source: str, results: list[dict], mal_id: int | None, year: int | None,
                 started: float) -> dict | None:
    """Склеенный результат поиска у источника source или None; started — начало поиска (time.monotonic)."""
    same = [result for result in results if mal_id and result.get("mal_id") == mal_id]
    budget = min(JOIN_TIMEOUT, ANSWER_BY - (time.monotonic() - started))
    if len(same) < 2 or source not in LOADERS or budget <= 0:
        return None
    try:
        return await asyncio.wait_for(_joined(source, same, mal_id, year), budget)
    except Exception as exc:  # noqa: BLE001 — склейки нет, результаты как были; причина — в журнале
        log.info("title parts: mal %s at %s not joined (%s: %s)", mal_id, source, type(exc).__name__, exc)
        return None


def episodes(source: str, key: str) -> list[dict] | None:
    """Серии склеенного результата поиска с новыми ключами; ключ не склеенного (или забыт) — None, раздел идёт
    дальше как был. Склеенный другого источника — 400 bad episode source."""
    try:
        obj = sources.get(key)
    except HTTPException:
        return None
    if not isinstance(obj, Joined):
        return None
    if obj.source != source:
        raise HTTPException(400, "bad episode source")
    return [{"num": num, "title": None, "key": sources.put(payload), "preview": None}
            for num, payload in obj.episodes]
