"""
Самопроверка (П18): правила автомата — чистые функции, «сейчас» приходит параметром.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Круг проб решается целиком в его конце (apply_round), по §4 проекта П18:
    - выключить: 3 неудачные пробы подряд; или у зрителей за 15 минут не меньше 6 попыток, неудач — половина и
      больше, и неудачи — по 3 разным адресам и больше;
    - включить: не раньше 30 минут после выключения и после 3 удачных проб подряд — «Включён пробно». Пробно —
      15 минут: у зрителей с начала пробы 3 попытки и больше, неудач половина и больше → снова выключен;
    - дребезг: 3 автовыключения за сутки → «Выключен до решения человека», вернуть — только reset («Включить снова»);
    - ручное сильнее: пробы и счёт идут, автомат не включает и не выключает;
    - наша сторона: в круге не прошли все пробуемые цели группы, их не меньше двух → не выключается ничего, пока не
      пройдёт хоть одна; счёт проб в такие круги стоит;
    - последний работающий в группе не выключается (held); у источников считаются только дающие кадры (Г);
    - Д: тайтл не проходит 12 кругов подряд, а второй все эти круги проходит → «Заменить тайтл пробы».
Проба цели — ok, если прошёл хоть один тайтл; fail — если не прошли все; иначе unknown: в счёт не идёт.
"""
from __future__ import annotations

from typing import Callable

from core.functions.selfcheck.model import Change, Group, Probe, Target
from core.functions.selfcheck.window import Stats

OFF_PROBES = 3
ON_PROBES = 3
ON_AFTER = 30 * 60
TRIAL = 15 * 60
VIEW_ATTEMPTS, VIEW_TRIAL_ATTEMPTS, VIEW_ADDRESSES = 6, 3, 3
FLAP_OFFS, FLAP_SPAN = 3, 24 * 3600
STALE_ROUNDS = 12
HISTORY = 50
REASONS = ("probe_failed", "viewers_failed", "flapping")
# Окно зрителей цели: (имя, с какого времени или None — 15 минут) → счёт
Viewers = Callable[[str, int | None], Stats]


class NotFlapping(ValueError):
    """Сброс нужен только после дребезга (в панели — 409 not_flapping)."""


def apply_round(group: Group, probes: dict[str, Probe], viewers: Viewers, manual: set[str], now: int,
                mode: str) -> list[Change]:
    """Конец круга: тайтлы и кадры по ответам, наша сторона, счёт проб, решение по каждой цели."""
    changes: list[Change] = []
    for name, probe in probes.items():
        if (target := group.targets.get(name)) is not None:
            _titles(group, target, probe, changes)
            if probe.frames is not None and probe.frames != target.gives_frames:
                target.gives_frames = probe.frames
                changes.append(Change(group.what, name, "frames", f"gives frames: {probe.frames}"))
    _our_side(group, probes, now, changes)
    for target in group.targets.values():
        if (probe := probes.get(target.name)) is not None and group.our_side is None:
            _count(target, probe.outcome)
        target.auto_offs = [at for at in target.auto_offs if now - at < FLAP_SPAN]
        if target.name in manual or not target.gives_frames:
            _release(group, target, changes)
            continue
        _decide(group, target, viewers, manual, now, mode, changes)
    return changes


def reset(group: Group, name: str, now: int, mode: str) -> Change:
    """«Включить снова» после дребезга: пробно, автовыключения — с нуля; не после дребезга — NotFlapping."""
    target = group.targets[name]
    if target.state != "off_auto" or target.reason != "flapping":
        raise NotFlapping(name)
    changes: list[Change] = []
    target.auto_offs, target.fails, target.oks = [], 0, 0
    _set(group, target, "on", None, True, now, mode, changes, note="reset")
    return changes[0]


def _titles(group: Group, target: Target, probe: Probe, changes: list[Change]) -> None:
    """Д: счёт каждого тайтла подряд и отметка «Заменить тайтл пробы»."""
    for item in probe.titles:
        mal = item.mal_id
        if item.result == "ok":
            target.title_oks[mal], target.title_fails[mal] = target.title_oks.get(mal, 0) + 1, 0
        elif item.result == "fail":
            target.title_fails[mal], target.title_oks[mal] = target.title_fails.get(mal, 0) + 1, 0
    ids = [item.mal_id for item in probe.titles]
    stale = next((m for m in ids if target.title_fails.get(m, 0) >= STALE_ROUNDS
                  and any(target.title_oks.get(other, 0) >= STALE_ROUNDS for other in ids if other != m)), None)
    if stale != target.stale_title:
        target.stale_title = stale
        changes.append(Change(group.what, target.name, "stale", f"stale probe title: {stale}"))


def _our_side(group: Group, probes: dict[str, Probe], now: int, changes: list[Change]) -> None:
    """Не прошли все пробуемые цели группы с кадрами (unknown — мимо), их не меньше двух → наша сторона до успеха."""
    outcomes = [probes[t.name].outcome for t in group.targets.values() if t.gives_frames and t.name in probes]
    outcomes = [outcome for outcome in outcomes if outcome != "unknown"]
    if len(outcomes) >= 2 and all(outcome == "fail" for outcome in outcomes):
        if group.our_side is None:
            group.our_side = now
            changes.append(Change(group.what, "", "our_side", "our side failing"))
    elif "ok" in outcomes and group.our_side is not None:
        group.our_side = None
        changes.append(Change(group.what, "", "our_side", "our side passed"))


def _count(target: Target, outcome: str) -> None:
    """Пробы подряд: удачные и неудачные; unknown счёт не трогает."""
    if outcome == "ok":
        target.oks, target.fails = target.oks + 1, 0
    elif outcome == "fail":
        target.fails, target.oks = target.fails + 1, 0


def _decide(group: Group, target: Target, viewers: Viewers, manual: set[str], now: int, mode: str,
            changes: list[Change]) -> None:
    """Решение по цели, которую ведёт автомат: включить, выключить (или удержать последней), снять пробу."""
    if target.state != "on":
        if target.reason != "flapping" and now - target.since >= ON_AFTER and target.oks >= ON_PROBES:
            _set(group, target, "on", None, True, now, mode, changes)
            target.fails = target.oks = 0
        return
    why = _why_off(target, viewers)
    if why is None:
        _release(group, target, changes)
        if target.trial and now - target.since >= TRIAL:
            _set(group, target, "on", None, False, now, mode, changes)
        return
    if group.our_side is not None:
        return
    if not any(other is not target and other.state == "on" and other.gives_frames and other.name not in manual
               for other in group.targets.values()):
        if not target.held:
            target.held = True
            changes.append(Change(group.what, target.name, "held", f"{why}: the last working, kept on"))
        return
    target.auto_offs.append(now)
    reason = "flapping" if len(target.auto_offs) >= FLAP_OFFS else why
    _set(group, target, "off_auto", reason, False, now, mode, changes)
    target.fails, target.oks, target.held = 0, 0, False  # смена состояния выше уже даёт событие панели


def _release(group: Group, target: Target, changes: list[Change]) -> None:
    """Снять отметку «Последний работающий» — тоже смена: панель живёт на событиях, иначе отметка висела бы."""
    if target.held:
        target.held = False
        changes.append(Change(group.what, target.name, "held", "released"))


def _why_off(target: Target, viewers: Viewers) -> str | None:
    """Повод выключить: пробы подряд или зрители (пробно — с начала пробы и без счёта адресов)."""
    if target.fails >= OFF_PROBES:
        return "probe_failed"
    seen = viewers(target.name, target.since if target.trial else None)
    if target.trial:
        enough = seen.attempts >= VIEW_TRIAL_ATTEMPTS
    else:
        enough = seen.attempts >= VIEW_ATTEMPTS and seen.addresses_failed >= VIEW_ADDRESSES
    return "viewers_failed" if enough and seen.failures * 2 >= seen.attempts else None


def _set(group: Group, target: Target, state: str, reason: str | None, trial: bool, now: int, mode: str,
         changes: list[Change], note: str | None = None) -> None:
    """Новое состояние цели: запись истории (последние 50, с режимом observe или act) и смена для журнала."""
    before = target.label()
    target.state, target.reason, target.trial, target.since = state, reason, trial, now
    entry = {"at": now, "state": state, "reason": note or reason, "trial": trial, "mode": mode}
    target.history = [*target.history, entry][-HISTORY:]
    changes.append(Change(group.what, target.name, "state", f"{before} -> {target.label()}"))
