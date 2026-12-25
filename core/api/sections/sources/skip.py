"""
Поиск и просмотр у источников, часть: края опенинга и эндинга серии от своего поиска по звуку (/src/skip).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Страница спрашивает по ключу озвучки (/src/dubs), номеру серии и длине файла у плеера (d, с). Группа — тайтл ключа
(поиск по номеру MAL), вид плеера (CVH или Kodik) и имя озвучки, как их сравнивает страница
(core/functions/skip_store.py, group_of). Края отдаются, только если длина файла у зрителя совпала с той, по которой их
искали (±SAME): иначе это другой файл, и краёв нет; расхождение больше RECHECK — серия один раз встаёт ночью на
пересчёт. Строки ещё нет — серия и следующая встают в очередь днём, соседи N−2, N−1, N+2 — ночью; один посетитель
ставит не чаще QUEUE_RATE раз в час. Выключатель панели выключен, тайтл не из его списка, ключ не той озвучки — края
пустые без обращения к базе. Времена — секунды с одной цифрой после запятой; from — чей край (audio — свой поиск).
"""
from __future__ import annotations

import asyncio
import math
import re
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from core.classes.clock import utc_now
from core.functions import rate_limit, site_settings, skip_queue, skip_store, sources
from core.functions.skip_store import Group, Times

router = APIRouter()

KEY = re.compile(r"[0-9a-f]{32}")
SAME = 10      # десятых: расхождение длины, при котором файл тот же
RECHECK = 20   # десятых: расхождение, после которого серию пересчитывают
QUEUE_RATE = 30
_queued = rate_limit.SlidingWindow(QUEUE_RATE, 3600)


def _empty(duration: int | None = None) -> dict[str, Any]:
    """Краёв нет; duration — длина файла, по которой их искали (десятые), если строка есть."""
    return {"op": None, "ed": None, "duration": None if duration is None else duration / 10,
            "from": {"op": None, "ed": None}}


@router.get("/src/skip")
async def skip(request: Request, key: str, episode: int, d: float) -> dict[str, Any]:
    """Края серии episode озвучки key при длине файла d секунд; неверный ключ, номер или длина — 400."""
    if not KEY.fullmatch(key) or not 1 <= episode <= 65535 or not (math.isfinite(d) and 60 <= d <= 14400):
        raise HTTPException(400, "bad_request")
    group = _group(key)
    if group is None or not site_settings.skip_on(group.mal_id):
        return _empty()
    found = await asyncio.to_thread(skip_store.times, group, episode)
    if found is None:
        await _queue(request, group, episode)
        return _empty()
    gap = abs(round(d * 10) - found.duration)
    if gap <= SAME:
        return _answer(found)
    if gap > RECHECK and await asyncio.to_thread(skip_store.mark_rechecked, group, episode):
        await asyncio.to_thread(skip_queue.add, group, [(episode, True, "length")], utc_now())
    return _empty(found.duration)


def _group(key: str) -> Group | None:
    """Группа озвучки под ключом: тайтл — номер MAL поиска; ключ не озвучки или тайтл не по номеру — None. Забытый
    ключ — 410, как у /src/videos."""
    title = sources.title_of(key) or ""
    if not title.startswith("mal:") or not title[4:].isdigit():
        return None
    obj = sources.get(key)
    if isinstance(obj, dict):
        if obj.get("type") != "dub":
            return None
        url, name = str(obj.get("iframe_url") or ""), obj.get("name")
    else:
        url, name = str(getattr(obj, "url", None) or ""), getattr(obj, "title", None) or getattr(obj, "name", None)
    return skip_store.group_of(int(title[4:]), "https:" + url if url.startswith("//") else url, name)


async def _queue(request: Request, group: Group, episode: int) -> None:
    """Краёв нет: серия и следующая — днём, соседи — ночью; посетителю — не чаще QUEUE_RATE раз в час."""
    visitor = rate_limit.visitor_key(rate_limit.client_ip(request))
    if _queued.retry_after(visitor):
        return
    _queued.hit(visitor)
    wanted = [(episode, False, "page"), (episode + 1, False, "next")]
    wanted += [(n, True, "near") for n in (episode - 2, episode - 1, episode + 2) if n >= 1]
    if await asyncio.to_thread(skip_queue.add, group, [w for w in wanted if w[0] <= 65535], utc_now()):
        skip_queue.wake()


def _answer(found: Times) -> dict[str, Any]:
    """Края строки в секундах."""
    op = [found.op_start / 10, found.op_end / 10] if found.op_start is not None and found.op_end is not None else None
    return {"op": op, "ed": None if found.ed_start is None else found.ed_start / 10, "duration": found.duration / 10,
            "from": {"op": found.op_from if op else None, "ed": found.ed_from if found.ed_start is not None else None}}
