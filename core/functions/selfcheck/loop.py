"""
Самопроверка (П18): круг проб раз в 5 минут — пробы по сдвигам, решение правилами в конце круга, смены — журналу,
строке selfcheck и сайту.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Пробы даёт обвязка (core.py): probe_player и probe_source — сторож импортов не даёт core/functions звать modules и
api. У каждой цели свой сдвиг в круге: её номер × 30 с + случайно до 20 с; источник без кадров пробуется раз в
6 кругов (30 минут), только для панели. Конец круга — rules.apply_round по группам под asyncio.Lock (под ним же
пойдут команды панели); окно зрителей — по ключам player:<вид> и source:<источник>. Смены: строка журнала на
каждую, строка selfcheck в базу (смена состояния или кадров), выключенное — сайту (offs.py; в act вкладки узнают
сразу). Круг — под GET_LOCK('asoplay:selfcheck', 0): замок у другого процесса — круг пропускается. Состояние — из
строки selfcheck: пока её не прочли, кругов нет (иначе первая запись затёрла бы историю). Первый круг — через 1–2
минуты после старта.
"""
from __future__ import annotations

import asyncio
import logging
import random
import time
from typing import Any, Awaitable, Callable

from core.functions import site_settings
from core.functions.selfcheck import offs, state, titles, window
from core.functions.selfcheck.model import Change, Group, Probe
from core.functions.selfcheck.rules import apply_round

log = logging.getLogger("asoplay.selfcheck")

PERIOD = 5 * 60
STEP, JITTER = 30, 20
FRAMELESS_EVERY = 6
FIRST = (60, 120)
KEYS = {"players": "player:", "sources": "source:"}
SAVED = {"state", "frames"}  # смены, которые меняют строку selfcheck; остальные отметки живут в памяти

Prober = Callable[[str, tuple[titles.Title, ...]], Awaitable[Probe]]
Sleep = Callable[[float], Awaitable[Any]]
probe_player: Prober | None = None
probe_source: Prober | None = None

groups: dict[str, Group] = {}
last: dict[tuple[str, str], tuple[int, Probe]] = {}  # последняя проба цели: когда и что — для обзора панели
lock = asyncio.Lock()
_task: asyncio.Task | None = None
_loaded = False
_busy = False


async def startup() -> None:
    """Состояние из строки, выключенное — сайту, круги — первый через 1–2 минуты (из core.py при старте)."""
    global _task
    if probe_player is None or probe_source is None:
        log.error("selfcheck: probes are not wired, no rounds")
        return
    await _load()
    if _task is None:
        _task = asyncio.create_task(_loop())


async def shutdown() -> None:
    """Остановить круги (из core.py при остановке)."""
    global _task
    if _task is not None:
        _task.cancel()
        _task = None


async def _load() -> bool:
    """Прочесть строку selfcheck поверх состояния по умолчанию; базы нет — False, круги подождут."""
    global groups, _loaded
    try:
        text = await asyncio.to_thread(state.read)
    except Exception as exc:  # noqa: BLE001 — база недоступна: строку прочтёт следующий круг
        log.warning("selfcheck: the row is not read yet (%s)", type(exc).__name__)
        return False
    fresh = state.new_groups(int(time.time()))
    state.decode(text, fresh)
    groups, _loaded = fresh, True
    _share()
    return True


async def _loop(sleep: Sleep | None = None) -> None:
    """Круги раз в PERIOD от начала круга; сбой круга — в журнал, следующий идёт по расписанию."""
    sleep = sleep or asyncio.sleep
    await sleep(random.uniform(*FIRST))
    number = 0
    while True:
        started = time.monotonic()
        try:
            await locked_round(number, sleep)
        except Exception:  # noqa: BLE001
            log.exception("selfcheck: the round failed")
        number += 1
        await sleep(max(0.0, PERIOD - (time.monotonic() - started)))


async def locked_round(number: int, sleep: Sleep | None = None) -> list[Change]:
    """Круг под замком базы; строки ещё нет — сначала она; замок у другого процесса — круга нет (строка журнала —
    только когда это меняется)."""
    global _busy
    if not _loaded and not await _load():
        return []
    try:
        taken = await asyncio.to_thread(state.take_lock)
    except Exception as exc:  # noqa: BLE001 — базы нет: круга нет, следующий — по расписанию
        log.warning("selfcheck: no round, the base is not reachable (%s)", type(exc).__name__)
        return []
    if _busy != (taken is None):
        _busy = taken is None
        log.info("selfcheck: %s", "rounds run in another process" if _busy else "rounds are back in this process")
    if taken is None:
        return []
    try:
        return await run_round(number, sleep)
    finally:
        await asyncio.to_thread(taken.close)


async def run_round(number: int, sleep: Sleep | None = None) -> list[Change]:
    """Пробы целей по их сдвигам, потом решение по группам под замком и смены."""
    sleep = sleep or asyncio.sleep
    plan = _plan(number)
    found = await asyncio.gather(*(_probe(what, name, delay, sleep) for what, name, delay in plan))
    probes: dict[str, dict[str, Probe]] = {what: {} for what in groups}
    for (what, name, _delay), probe in zip(plan, found):
        if probe is not None:
            probes[what][name] = probe
    async with lock:
        now, mode = int(time.time()), "act" if site_settings.selfcheck_acts() else "observe"
        changes: list[Change] = []
        for what, group in groups.items():
            def seen(name: str, since: int | None, key: str = KEYS[what]) -> window.Stats:
                """Окно зрителей цели за 15 минут (пробно — с начала пробы)."""
                return window.WINDOW.stats(key + name, now, since)
            changes += apply_round(group, probes[what], seen, _manual(what), now, mode)
        last.update({(what, name): (now, probe) for what, items in probes.items() for name, probe in items.items()})
        if changes:
            await _publish(changes)
    return changes


def _plan(number: int) -> list[tuple[str, str, float]]:
    """Цели круга со сдвигами: номер цели (виды плеера, затем источники) × STEP + до JITTER; источник без кадров —
    только в каждом FRAMELESS_EVERY-м круге."""
    every = [(what, name) for what, group in groups.items() for name in group.targets]
    return [(what, name, index * STEP + random.uniform(0, JITTER)) for index, (what, name) in enumerate(every)
            if groups[what].targets[name].gives_frames or number % FRAMELESS_EVERY == 0]


async def _probe(what: str, name: str, delay: float, sleep: Sleep) -> Probe | None:
    """Проба цели после её сдвига; сбой самой пробы — в журнал, у цели в этом круге пробы нет."""
    await sleep(delay)
    probe, pairs = (probe_player, titles.PLAYERS) if what == "players" else (probe_source, titles.SOURCES)
    try:
        return await probe(name, pairs[name])
    except Exception:  # noqa: BLE001
        log.exception("selfcheck: the %s probe of %s failed", what, name)
        return None


def _manual(what: str) -> set[str]:
    """Выключенное в панели: виды плеера (players_off) или источники (enabled = false)."""
    if what == "players":
        return set(site_settings.state.settings.players_off)
    return {item["id"] for item in site_settings.sources_view() if not item["enabled"]}


async def _publish(changes: list[Change]) -> None:
    """Смены круга: строка журнала на каждую, строка selfcheck в базу, выключенное — сайту."""
    for change in changes:
        log.info("selfcheck %s%s: %s", change.what, f" {change.name}" if change.name else "", change.text)
    if any(change.kind in SAVED for change in changes):
        try:
            text = state.encode(groups)
        except state.RowTooBig:
            text = None  # encode уже сказал в журнал
        if text is not None:
            try:
                await asyncio.to_thread(state.save, text)
            except Exception:  # noqa: BLE001 — база недоступна: состояние в памяти, запишет следующая смена
                log.exception("selfcheck: the row is not written")
    _share()


def _share() -> None:
    """Выключенное автоматом — сайту (offs.py); в act вкладки узнают сразу, со статусом сервера."""
    off = {what: [name for name, target in group.targets.items() if target.state == "off_auto"]
           for what, group in groups.items()}
    if offs.set_offs(off.get("players", ()), off.get("sources", ())) and site_settings.selfcheck_acts():
        site_settings.changed({"selfcheck"})
