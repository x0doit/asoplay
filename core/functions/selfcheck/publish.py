"""
Самопроверка (П18): что автомат сообщает наружу — строки журнала, строку selfcheck, выключенное сайту, панели снимок
для обзора и кадр admin_changed.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Всё это зовут под замком автомата (loop.lock): конец круга и команды панели (commands.py). Снимок — копия того, что
видит панель: состояния, отметки и последняя проба каждой цели, «наша сторона» групп. Он подменяется целиком, поэтому
обзор (поток) читает его без замка. Кадр admin_changed {tab: players | sources} и {tab: overview} — при каждой смене,
не при каждой пробе (П18 §7). Шлёт его announce, её ставит обвязка (core.py): хаб соцсети выше по слоям, связь —
снаружи, а не импортом.
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from typing import Callable

from core.functions import site_settings
from core.functions.selfcheck import offs, state
from core.functions.selfcheck.model import Change, Group, Probe

log = logging.getLogger("asoplay.selfcheck")

SAVED = {"state", "frames"}  # смены, которые меняют строку selfcheck; остальные отметки живут в памяти
# Кадр панели admin_changed {tab}; ставит core.py, не связан — кадра нет
announce: Callable[[str], None] | None = None


@dataclass(frozen=True)
class Seen:
    """Цель глазами панели на конец круга или команды: поля автомата и последняя проба (когда и что)."""

    state: str
    reason: str | None
    trial: bool
    since: int
    held: bool
    gives_frames: bool
    stale_title: int | None
    history: tuple[dict, ...]
    probe: tuple[int, Probe] | None


@dataclass(frozen=True)
class Snapshot:
    """Снимок для обзора: цели по группам и с какого времени у группы «Сбой на нашей стороне» (None — сбоя нет)."""

    targets: dict[str, dict[str, Seen]]
    our_side: dict[str, int | None]


snapshot = Snapshot({}, {})


def take(groups: dict[str, Group], last: dict[tuple[str, str], tuple[int, Probe]]) -> None:
    """Новый снимок для обзора из состояния автомата и последних проб — подменяет прежний целиком."""
    global snapshot
    snapshot = Snapshot(
        {what: {name: Seen(t.state, t.reason, t.trial, t.since, t.held, t.gives_frames, t.stale_title,
                           tuple(t.history), last.get((what, name))) for name, t in group.targets.items()}
         for what, group in groups.items()},
        {what: group.our_side for what, group in groups.items()})


async def changed(groups: dict[str, Group], changes: list[Change], saved: bool = False) -> None:
    """Смены: строка журнала на каждую, строка selfcheck в базу (saved — её уже записала команда), выключенное —
    сайту, панели — admin_changed по вкладкам смен и обзору."""
    for change in changes:
        log.info("selfcheck %s%s: %s", change.what, f" {change.name}" if change.name else "", change.text)
    if not saved and any(change.kind in SAVED for change in changes):
        await _save(groups)
    share(groups)
    if announce is not None:
        for tab in (*dict.fromkeys(change.what for change in changes), "overview"):
            announce(tab)


async def _save(groups: dict[str, Group]) -> None:
    """Строка selfcheck в базу; больше 48 КБ или база недоступна — в журнал, состояние остаётся в памяти."""
    try:
        text = state.encode(groups)
    except state.RowTooBig:
        return  # encode уже сказал в журнал
    try:
        await asyncio.to_thread(state.save, text)
    except Exception:  # noqa: BLE001 — база недоступна: запишет следующая смена
        log.exception("selfcheck: the row is not written")


def share(groups: dict[str, Group]) -> None:
    """Выключенное автоматом — сайту (offs.py); в act вкладки узнают сразу, со статусом сервера."""
    off = {what: [name for name, target in group.targets.items() if target.state == "off_auto"]
           for what, group in groups.items()}
    if offs.set_offs(off.get("players", ()), off.get("sources", ())) and site_settings.selfcheck_acts():
        site_settings.changed({"selfcheck"})
