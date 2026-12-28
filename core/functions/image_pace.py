"""
Темп и паузы источников наполнения картинок (core/functions/image_fill.py): хостов картинок, AniList и каталога.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Не чаще раза в GAP секунд на хост картинок и на AniList, каталог — раз в JIKAN_GAP (pace, ask). Пауза источника
на PAUSE секунд — его тайтлы ждут её конца (Wait): у AniList и каталога — отказ (403, 429), у хоста картинок — 429
или 403 с REFUSALS разных адресов подряд (refused; один 403 — окончательно только для своего адреса); у всех —
NET_FAILS сетевых сбоев подряд (trouble). Одиночный сбой — повтор через RETRY; ответ — счёт сбоев с нуля (ok).
Wait.own — тайтл ждёт из-за своего сбоя (а не паузы источника или занятых мест): таких попыток у него TRIES.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from core.functions import image_titles

log = logging.getLogger("asoplay.images")

GAP = 2.0
JIKAN_GAP = 4.0
PAUSE = 3600.0
NET_FAILS = 3
RETRY = 60.0
REFUSALS = 3
TRIES = 3
ANILIST, CATALOG = "graphql.anilist.co", "catalog"

_last: dict[str, float] = {}    # источник → когда к нему ходили (monotonic)
_paused: dict[str, float] = {}  # источник → до какого времени пауза (Unix)
_fails: dict[str, int] = {}     # источник → сетевых сбоев подряд
_refusals: dict[str, set[str]] = {}  # хост → адреса подряд с 403


class Wait(Exception):
    """Тайтл сейчас не доделать: источник на паузе или сбой — снова не раньше until (Unix); own — сбой самого тайтла."""

    def __init__(self, until: float, *, own: bool = False):
        """until — когда пробовать снова, own — из-за собственного сбоя, а не паузы источника или занятых мест."""
        super().__init__(f"wait until {until:.0f}")
        self.until, self.own = until, own


async def pace(source: str, gap: float) -> None:
    """Подождать, пока к источнику можно снова: не чаще раза в gap секунд."""
    wait = _last.get(source, -gap) + gap - time.monotonic()
    if wait > 0:
        await asyncio.sleep(wait)
    _last[source] = time.monotonic()


def paused(source: str) -> bool:
    """Источник на паузе."""
    return _paused.get(source, 0) > time.time()


def ready(source: str) -> None:
    """Источник на паузе — тайтл ждёт её конца."""
    if paused(source):
        raise Wait(_paused[source])


def trouble(source: str, refused: bool) -> Wait:
    """Сбой источника: отказ — пауза сразу, сетевой — после NET_FAILS подряд, иначе повтор через RETRY."""
    _fails[source] = _fails.get(source, 0) + 1
    if refused or _fails[source] >= NET_FAILS:
        _pause(source)
        return Wait(_paused[source], own=True)
    return Wait(time.time() + RETRY, own=True)


def _pause(source: str) -> None:
    """Пауза источника на PAUSE секунд."""
    _paused[source] = time.time() + PAUSE
    _fails.pop(source, None)
    _refusals.pop(source, None)
    log.warning("Image fill pauses %s for %d s", source, PAUSE)


def refused(host: str, url: str) -> Wait | None:
    """403 на адресе — окончательно для него; REFUSALS разных адресов хоста подряд — пауза хоста, и тайтл, на котором
    она встала, ждёт её конца как своей попытки (ответ — этот Wait)."""
    seen = _refusals.setdefault(host, set())
    seen.add(url)
    if len(seen) < REFUSALS:
        return None
    _pause(host)
    return Wait(_paused[host], own=True)


async def ask(source: str, gap: float, call: Any) -> Any:
    """Спросить каталог или AniList в темпе: call() — его запрос; не ответил (image_titles.SourceDown) — Wait."""
    ready(source)
    await pace(source, gap)
    try:
        answer = await call()
    except image_titles.SourceDown as exc:
        raise trouble(source, exc.refused) from None
    ok(source)
    return answer


def ok(source: str) -> None:
    """Источник ответил по делу (картинкой или окончательным «нет»): счёт сетевых сбоев и отказов подряд — с нуля."""
    _fails.pop(source, None)
    _refusals.pop(source, None)


def paused_until() -> dict[str, float]:
    """Паузы источников: источник → до какого времени (Unix)."""
    return dict(_paused)
