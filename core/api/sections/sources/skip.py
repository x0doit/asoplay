"""
Поиск и просмотр у источников, часть: края опенинга и эндинга серии от своего поиска по звуку и поправок зрителей
(/src/skip, /src/skip/fix).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Страница спрашивает по ключу озвучки (/src/dubs), номеру серии и длине файла у плеера (d, с). Группа — тайтл ключа
(поиск по номеру MAL), вид плеера (CVH или Kodik) и имя озвучки, как их сравнивает страница
(core/functions/skip_store.py, group_of). Края отдаются, только если длина файла у зрителя совпала с той, по которой их
искали (±SAME): иначе это другой файл, и краёв нет; расхождение больше RECHECK — серия один раз встаёт ночью на
пересчёт. Свой поиск серию не смотрел или края у неё не все (опенинг парой и эндинг) — в очередь встают N−1, N, N+1,
N+2 днём и N−2 ночью, кроме серий с отпечатками: «точно» — от двух соседей (core/functions/skip/neighbours.py), и
днём их хватает и этой серии, и следующей. Один посетитель ставит не чаще QUEUE_RATE раз в час. Выключатель панели
выключен, тайтл не из его списка, ключ не той озвучки — края пустые без обращения к базе. Времена — секунды с одной
цифрой после запятой; from — чей край (audio — свой поиск, people — сошлись двое зрителей), край пары опенинга бывает
null. fixes — можно ли поправить края («Неточно?»), mine — свои поправки вошедшего: ему они видны сразу.

POST /src/skip/fix — поправка вошедшего: те же ключ, серия и длина и края, что он поправил
(core/functions/skip_fixes.py). Тело — JSON: чужой сайт без разрешения CORS его не пошлёт; не больше FIX_RATE поправок
в час на человека. Выключено — 403 off, другой файл — 409 other_file, край за концом файла, начало эндинга в первой
половине или начало опенинга не раньше конца — 422 bad_edges. Край для всех сменился — кадр «skips» вкладкам серии и
панели кадр admin_changed {tab: "skip", id}: в её списке серий край людей.
"""
from __future__ import annotations

import asyncio
import math
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from core.auth import current_user_optional, current_user_required
from core.classes.clock import utc_now
from core.functions import rate_limit, realtime, site_settings, skip_fixes, skip_queue, skip_store, sources
from core.functions.skip_store import Group, Times

router = APIRouter()

KEY = re.compile(r"[0-9a-f]{32}")
SAME = skip_store.SAME  # десятых: расхождение длины, при котором файл тот же
RECHECK = 20   # десятых: расхождение, после которого серию пересчитывают
QUEUE_RATE = 30
FIX_RATE = 30  # поправок в час на человека
_queued = rate_limit.SlidingWindow(QUEUE_RATE, 3600)
_fixed = rate_limit.SlidingWindow(FIX_RATE, 3600)


class FixIn(BaseModel):
    """Поправка зрителя: ключ озвучки, серия, длина файла у плеера и края, которые он поправил (секунды)."""

    key: str = Field(pattern=r"^[0-9a-f]{32}$")
    episode: int = Field(ge=1, le=65535)
    d: float = Field(ge=60, le=14400, allow_inf_nan=False)
    op_start: float | None = Field(default=None, ge=0, le=14400, allow_inf_nan=False)
    op_end: float | None = Field(default=None, ge=0, le=14400, allow_inf_nan=False)
    ed_start: float | None = Field(default=None, ge=0, le=14400, allow_inf_nan=False)


def _empty(duration: int | None = None, fixes: bool = False) -> dict[str, Any]:
    """Краёв нет; duration — длина файла, по которой их искали (десятые), если строка есть; fixes — можно ли
    поправить."""
    return {"op": None, "ed": None, "duration": None if duration is None else duration / 10,
            "from": {"op": None, "ed": None}, "fixes": fixes, "mine": None}


@router.get("/src/skip")
async def skip(request: Request, key: str, episode: int, d: float,
               user: dict[str, Any] | None = Depends(current_user_optional)) -> dict[str, Any]:
    """Края серии episode озвучки key при длине файла d секунд; неверный ключ, номер или длина — 400."""
    if not KEY.fullmatch(key) or not 1 <= episode <= 65535 or not (math.isfinite(d) and 60 <= d <= 14400):
        raise HTTPException(400, "bad_request")
    group = _group(key)
    if group is None or not site_settings.skip_on(group.mal_id):
        return _empty()
    found = await asyncio.to_thread(skip_store.times, group, episode)
    if not _whole(found):
        await _queue(request, group, episode)
    if found is None:
        return _empty(fixes=True)
    gap = abs(round(d * 10) - found.duration)
    if gap <= SAME:
        mine = await asyncio.to_thread(skip_fixes.own, int(user["id"]), group, episode) if user else {}
        return _answer(found, mine)
    if gap > RECHECK and await asyncio.to_thread(skip_store.mark_rechecked, group, episode):
        await asyncio.to_thread(skip_queue.add, group, [(episode, True, "length")], utc_now())
    return _empty(found.duration)


@router.post("/src/skip/fix")
async def skip_fix(body: FixIn, user: dict[str, Any] = Depends(current_user_required)) -> dict[str, Any]:
    """Поправка вошедшего: свои края видны ему сразу, общие — когда сошлись двое."""
    d10 = round(body.d * 10)
    values = {edge: round(v * 10) for edge in skip_fixes.EDGES if (v := getattr(body, edge)) is not None}
    start, end = values.get("op_start"), values.get("op_end")
    if (not values or max(values.values()) > d10 or values.get("ed_start", d10) * 2 < d10
            or (start is not None and end is not None and start >= end)):
        raise HTTPException(422, "bad_edges")
    group = _group(body.key)
    if group is None or not site_settings.skip_on(group.mal_id):
        raise HTTPException(403, "off")
    uid = int(user["id"])
    wait = _fixed.retry_after(str(uid))
    if wait:
        raise HTTPException(429, "rate_limited", headers={"Retry-After": str(wait)})
    _fixed.hit(str(uid))
    try:
        shared = await asyncio.to_thread(skip_fixes.save, uid, group, body.episode, d10, values, utc_now())
    except skip_fixes.OtherFile:
        raise HTTPException(409, "other_file") from None
    if shared:
        await realtime.hub.skips_event(group.mal_id, body.episode, group.kind, group.dub)
        realtime.hub.social.send({"type": "admin_changed", "tab": "skip", "id": group.mal_id})
    return {"ok": True, "shared": shared}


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


def _whole(found: Times | None) -> bool:
    """Свой поиск серию смотрел, и края у неё все: опенинг парой и эндинг."""
    return found is not None and found.searched and None not in (found.op_start, found.op_end, found.ed_start)


async def _queue(request: Request, group: Group, episode: int) -> None:
    """Края не все: N−1…N+2 — днём (у N и N+1 по два соседа), N−2 — ночью, кроме серий с отпечатками; посетителю —
    не чаще QUEUE_RATE раз в час (открытие, которому ставить некого, не в счёт)."""
    visitor = rate_limit.visitor_key(rate_limit.client_ip(request))
    if _queued.retry_after(visitor):
        return
    wanted = [(episode, False, "page"), (episode + 1, False, "next"), (episode - 1, False, "near"),
              (episode + 2, False, "near"), (episode - 2, True, "near")]
    wanted = [w for w in wanted if 1 <= w[0] <= 65535]
    printed = await asyncio.to_thread(skip_store.printed, group, [n for n, _, _ in wanted])
    wanted = [w for w in wanted if w[0] not in printed]
    if not wanted:
        return
    _queued.hit(visitor)
    if await asyncio.to_thread(skip_queue.add, group, wanted, utc_now()):
        skip_queue.wake()


def _sec(value: int | None) -> float | None:
    """Десятые — в секунды; нет — None."""
    return None if value is None else value / 10


def _answer(found: Times, mine: dict[str, int]) -> dict[str, Any]:
    """Края строки в секундах (у опенинга край пары может быть null) и свои поправки зрителя."""
    has_op = found.op_start is not None or found.op_end is not None
    ed_from = found.ed_from if found.ed_start is not None else None
    return {"op": [_sec(found.op_start), _sec(found.op_end)] if has_op else None, "ed": _sec(found.ed_start),
            "duration": found.duration / 10,
            "from": {"op": found.op_from if has_op else None, "ed": ed_from},
            "fixes": True, "mine": {edge: value / 10 for edge, value in mine.items()} or None}
