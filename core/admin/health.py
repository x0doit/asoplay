"""
Админ-API: самопроверка плееров и источников (П18) — виды плеера и поля источников для обзора, «Включить снова»
после дребезга.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/admin: вход router.py подключает части по порядку. Обзор (summary.py) берёт отсюда health.players, поля
самопроверки к health.sources, health.our_side и health.mode. Состояние автомата — из его снимка
(core/functions/selfcheck/publish.py), окно зрителей — живое, за 15 минут. Выключенное в панели (players_off,
enabled = false) — off_manual: ручное сильнее автомата. «Включить снова» — команда автомату (selfcheck/commands.py):
строку selfcheck и запись журнала health.reset он пишет одной транзакцией; не после дребезга — 409 not_flapping.
"""
from __future__ import annotations

import time
from typing import Any

from fastapi import APIRouter, Depends

from core.admin.audit import audit
from core.admin.auth import AdminError, admin_user, ok
from core.functions import player_hosts, site_settings
from core.functions.selfcheck import commands, loop, publish, state, titles, window
from core.functions.selfcheck.model import Probe
from core.functions.selfcheck.rules import NotFlapping

router = APIRouter()

KEYS = {"players": "player", "sources": "source"}  # группа автомата → ключ окна зрителей и цель в журнале панели


def players() -> list[dict[str, Any]]:
    """health.players: все виды плеера по порядку; у Alloha пробы нет — её не пробуем (П18 §2, А)."""
    snap, manual = publish.snapshot, set(site_settings.state.settings.players_off)
    return [{"kind": kind, **_target(snap, "players", kind, kind in manual)} for kind in player_hosts.PLAYER_KINDS]


def sources() -> dict[str, dict[str, Any]]:
    """Поля самопроверки к health.sources по id источника; auto: false — страница его не играет, автомат его не
    трогает (П18 §1, Г)."""
    snap, fields = publish.snapshot, {}
    for item in site_settings.sources_view():
        seen = snap.targets.get("sources", {}).get(item["id"])
        frames = seen.gives_frames if seen else state.FRAMES.get(item["id"], False)
        fields[item["id"]] = {**_target(snap, "sources", item["id"], not item["enabled"]), "auto": frames,
                              "gives_frames": frames}
    return fields


def our_side() -> list[dict[str, Any]]:
    """health.our_side: группы со «Сбоем на нашей стороне», у каждой своё время — [{since, what}]; сбоя нет — []."""
    return [{"since": since, "what": what} for what, since in publish.snapshot.our_side.items() if since is not None]


def mode() -> str:
    """health.mode: observe — автомат только наблюдает, act — сайт видит выключенное им."""
    return loop.mode()


def _target(snap: publish.Snapshot, what: str, name: str, manual: bool) -> dict[str, Any]:
    """Цель для панели: состояние (ручное сильнее), отметки, последняя проба, окно зрителей и история смен. Цели нет
    в снимке (Alloha; строку ещё не прочли) — включена, без пробы и истории."""
    seen = snap.targets.get(what, {}).get(name)
    stats = window.WINDOW.stats(f"{KEYS[what]}:{name}", time.time())
    own = seen is not None and not manual  # когда выключили вручную, знает журнал панели, а не автомат
    return {
        "state": "off_manual" if manual else seen.state if seen else "on",
        "reason": seen.reason if own else None,
        "trial": seen.trial if own else False,
        "since": seen.since if own else None,
        "held": "last" if seen and seen.held else None,
        "stale_title": seen.stale_title if seen else None,
        "probe": _probe(seen.probe) if seen else None,
        "viewers_15m": {"attempts": stats.attempts, "failures": stats.failures,
                        "addresses_failed": stats.addresses_failed, "window_from": stats.window_from},
        "history": list(seen.history) if seen else [],
    }


def _probe(last: tuple[int, Probe] | None) -> dict[str, Any] | None:
    """Последняя проба: когда, исход (ok — true, fail — false, unknown — null) и тайтлы с названиями."""
    if last is None:
        return None
    at, probe = last
    return {"at": at, "ok": {"ok": True, "fail": False}.get(probe.outcome),
            "titles": [{"mal_id": item.mal_id, "title": titles.name_of(item.mal_id), "result": item.result,
                        "status": item.status, "ms": item.ms} for item in probe.titles]}


@router.post("/health/players/{kind}/reset")
async def reset_player(kind: str, admin: int = Depends(admin_user)) -> dict[str, Any]:
    """POST /api/admin/health/players/{kind}/reset — «Включить снова» вид плеера после дребезга; ответ — вид, как
    в health.players."""
    if kind not in player_hosts.PLAYER_KINDS:
        raise AdminError(404, "not_found", "Нет такого вида плеера")
    await _reset("players", kind, admin)
    manual = kind in site_settings.state.settings.players_off
    return ok({"kind": kind, **_target(publish.snapshot, "players", kind, manual)})


@router.post("/health/sources/{source}/reset")
async def reset_source(source: str, admin: int = Depends(admin_user)) -> dict[str, Any]:
    """POST /api/admin/health/sources/{source}/reset — «Включить снова» источник после дребезга; ответ — id и поля
    самопроверки, как в health.sources."""
    if source not in site_settings.SOURCE_NAMES:
        raise AdminError(404, "not_found", "Нет такого источника")
    await _reset("sources", source, admin)
    return ok({"id": source, **sources()[source]})


async def _reset(what: str, name: str, admin: int) -> None:
    """Команда автомату; запись журнала панели — в его транзакции: health.reset, цель player:<вид> или source:<id>,
    подробности {from} — состояние до сброса."""
    def record(cur: Any, before: str) -> None:
        """Запись журнала в транзакции строки selfcheck."""
        audit(cur, admin, "health.reset", f"{KEYS[what]}:{name}", {"from": before})
    try:
        await commands.reset(what, name, record)
    except NotFlapping:
        raise AdminError(409, "not_flapping", "Сброс нужен только после дребезга") from None
