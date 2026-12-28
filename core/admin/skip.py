"""
Админ-API: края администратора для поиска опенинга — группы серий тайтла, серии группы и края серии.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/admin: вход router.py подключает части по порядку, эту — последней. Данные и запись —
core/functions/skip_admin.py; времена — секунды с одной цифрой (в базе — десятые), время смен — Unix. Границы ввода —
как у /src/skip/fix: края 0…14 400 с, длина 60…14 400 с; опенинг — оба края, начало раньше конца и не дальше серии;
начало эндинга — во второй половине серии (иначе страница его молча не берёт). Края админа сменились — вкладкам серии
кадр skips, как у поправок зрителей; свои изменения панель сообщает своим вкладкам сама.
"""
from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from core.admin import auth
from core.admin.audit import unix
from core.admin.auth import AdminError, _after, _page, admin_user, ok
from core.admin.titles import MAL_MAX
from core.classes.clock import utc_now
from core.functions import realtime, site_settings, skip_admin
from core.functions.skip_store import DUB_MAX, KINDS, Group

router = APIRouter()

EPISODE_MAX = 65535  # как у /src/skip


def _bad(message: str) -> AdminError:
    """Ошибка ввода для панели: 422 validation_failed с текстом."""
    return AdminError(422, "validation_failed", message)


def _title(mal_id: int) -> int:
    """Номер MAL из пути; не 1…9 999 999 — 422."""
    if not 0 < mal_id < MAL_MAX:
        raise _bad("Неверный номер MAL")
    return mal_id


def _group(mal_id: int, kind: str, dub: str) -> Group:
    """Группа серий: тайтл, вид плеера (cvh или kodik) и озвучка, как её сравнивает страница (до 128 знаков)."""
    if kind not in KINDS:
        raise _bad("Неверное поле: kind")
    if not dub or len(dub) > DUB_MAX:
        raise _bad("Неверное поле: dub")
    return Group(_title(mal_id), kind, dub)


def _out(item: dict[str, Any]) -> dict[str, Any]:
    """Серия для панели: время смены — Unix-секунды."""
    return item | {"updated_at": unix(item["updated_at"])}


@router.get("/skip/titles/{mal_id}")
async def skip_title(mal_id: int, _admin: int = Depends(admin_user)) -> dict[str, Any]:
    """GET /api/admin/skip/titles/{mal_id} — группы серий тайтла и сколько в них серий с краем админа; on —
    пускает ли тайтл выключатель (выключен — сайт краёв не отдаёт, записывать можно)."""
    title, groups = await asyncio.to_thread(skip_admin.groups, _title(mal_id))
    return ok({"mal_id": mal_id, "title": title, "on": site_settings.skip_on(mal_id), "groups": groups})


@router.get("/skip/titles/{mal_id}/episodes")
async def skip_episodes(mal_id: int, kind: str = "", dub: str = "", cursor: str = "",
                        _admin: int = Depends(admin_user)) -> dict[str, Any]:
    """GET /api/admin/skip/titles/{mal_id}/episodes?kind=&dub=&cursor= — серии группы по возрастанию номера,
    по странице за раз; курсор — номер последней серии страницы."""
    group = _group(mal_id, kind, dub)
    items = await asyncio.to_thread(skip_admin.episodes, group, _after(cursor), auth.PAGE + 1)
    return ok(_page([_out(item) for item in items], "episode"))


class EdgesIn(BaseModel):
    """Края админа серии от панели, секунды: все поля обязательны; null — края админа нет (был — снимается)."""

    kind: str
    dub: str
    duration: float = Field(ge=60, le=14400, allow_inf_nan=False)
    op_start: float | None = Field(ge=0, le=14400, allow_inf_nan=False)
    op_end: float | None = Field(ge=0, le=14400, allow_inf_nan=False)
    ed_start: float | None = Field(ge=0, le=14400, allow_inf_nan=False)


def _edges(body: EdgesIn) -> tuple[tuple[int, int] | None, int | None, int]:
    """Края и длина в десятых: (опенинг парой или None, начало эндинга или None, длина файла)."""
    d = round(body.duration * 10)
    if (body.op_start is None) != (body.op_end is None):
        raise _bad("Опенинг — оба края")
    op = None if body.op_start is None or body.op_end is None else (round(body.op_start * 10), round(body.op_end * 10))
    if op and not op[0] < op[1] <= d:
        raise _bad("Опенинг — начало раньше конца, внутри серии")
    ed = None if body.ed_start is None else round(body.ed_start * 10)
    if ed is not None and ed >= d:
        raise _bad("Начало эндинга — внутри серии")
    if ed is not None and ed * 2 < d:
        raise _bad("Начало эндинга — во второй половине серии")
    return op, ed, d


@router.put("/skip/titles/{mal_id}/episodes/{episode}")
async def skip_put(mal_id: int, episode: int, body: EdgesIn, admin: int = Depends(admin_user)) -> dict[str, Any]:
    """PUT /api/admin/skip/titles/{mal_id}/episodes/{episode} — края админа серии; ответ — серия после записи."""
    group = _group(mal_id, body.kind, body.dub)
    if not 1 <= episode <= EPISODE_MAX:
        raise _bad("Неверный номер серии")
    op, ed, duration = _edges(body)
    try:
        item, changed = await asyncio.to_thread(skip_admin.save, admin, group, episode, duration, op, ed, utc_now())
    except skip_admin.NotFound:
        raise AdminError(404, "episode_not_found", "Свой поиск эту серию ещё не видел") from None
    except skip_admin.OtherFile:
        raise AdminError(409, "other_file", "Файл серии сменился — откройте список заново") from None
    if changed:
        await realtime.hub.skips_event(mal_id, episode, group.kind, group.dub)
    return ok(_out(item))
