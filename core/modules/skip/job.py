"""
Пропуск опенинга, свой поиск по звуку: фоновая задача — круг очереди.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Круг — раз в POLL с или сразу, когда страница поставила серию (skip_queue.wake). Его нет, пока выключатель панели
выключен (site_settings, skip), ffmpeg не установлен, сервер загружен или видео зрителей идёт быстро (net.busy) и пока
очередь у другого процесса (замок skip_traffic.take_lock — при замене без простоя второй процесс не качает). Под
замком: ночью — новые серии тайтлов из «Смотрю» (раз за ночь), после ночи — уборка (раз в сутки); места в окне и месяце
меньше предела серии — круг стоит до следующего окна (строка журнала — раз на окно). Дальше — серии одного тайтла
(episode.py) мимо источников на паузе. Остановка (замена процесса) бросает идущую серию сразу: её строка остаётся в
очереди, ffmpeg снимается, папка серии удаляется. Панели — кадр admin_changed {tab: "skip"} (_tell): смена состояния —
сразу, а пока поиск идёт — числа не чаще раза в TICK. Своего таймера у кадра нет, его зовёт круг; выключен — кадров нет.
"""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime
from typing import Any

from core.classes.clock import utc_now
from core.functions import realtime, site_settings, skip_queue, skip_store, skip_traffic
from core.modules.skip import audio, episode, net, titles

log = logging.getLogger("asoplay.skip")

POLL = 60.0  # с между кругами без работы
CLEAN_AFTER = 5  # час UTC, после которого — уборка (ночь кончилась)
TICK = 60.0  # с: пока поиск идёт, числа панели — не чаще раза в TICK

status = skip_traffic.status
_said: dict[str, object] = {}  # о чём уже сказали в журнал или что уже сделали: ffmpeg, limit, new, clean
_told: dict[str, Any] = {"state": "off", "at": 0.0}  # что и когда (monotonic) панель уже получила кадром
_tasks: list[asyncio.Task] = []


async def startup() -> None:
    """Круг очереди (из core/lifecycle.py); выключатель он смотрит сам, каждый круг."""
    if not _tasks:
        _tasks.append(asyncio.create_task(_loop()))


async def shutdown() -> None:
    """Остановить круг; повторный вызов ничего не делает."""
    for task in _tasks:
        task.cancel()
    await asyncio.gather(*_tasks, return_exceptions=True)
    _tasks.clear()
    status["state"] = "off"


async def _loop() -> None:
    """Временная папка — пустая, потом круги до отмены; сбой круга — строка журнала и следующий круг."""
    await asyncio.to_thread(audio.reset)
    while True:
        more = False
        try:
            more = await _round(utc_now())
        except Exception as exc:  # noqa: BLE001 — сбой круга не роняет задачу
            log.warning("skip: round failed: %s", type(exc).__name__)
        if not more:
            await skip_queue.wait(POLL)


def _state(name: str) -> bool:
    """Состояние для панели (смена — ей кадр, _tell); ответ — круг без работы."""
    status["state"] = name
    _tell(time.monotonic())
    return False


def _tell(now: float) -> None:
    """Панели — кадр admin_changed {tab: "skip"}: смена состояния — сразу, пока поиск идёт (running) — не чаще раза в
    TICK; выключен — кадров нет. Связи с соцсетью нет — кадр не ушёл, его повторит следующий вызов."""
    state = status["state"]
    if state == "off":
        _told["state"] = "off"
    elif state != _told["state"] or (state == "running" and now - _told["at"] >= TICK):
        if realtime.hub.social.send({"type": "admin_changed", "tab": "skip"}):
            _told.update(state=state, at=now)


async def _round(now: datetime) -> bool:
    """Один круг; ответ — была ли работа (тогда следующий — сразу)."""
    switch = site_settings.state.settings.skip
    if switch.mode == "off":
        return _state("off")
    if not audio.found():
        if not _said.get("ffmpeg"):
            _said["ffmpeg"] = True
            log.warning("skip: no ffmpeg, the queue waits")
        return _state("no_ffmpeg")
    if net.busy():
        return _state("paused")
    lock = await asyncio.to_thread(skip_traffic.take_lock)
    if lock is None:
        return _state("busy_lock")
    try:
        return await _locked(now, None if switch.mode == "all" else switch.titles)
    finally:
        await asyncio.to_thread(lock.close)


async def _locked(now: datetime, titles_only: frozenset[int] | None) -> bool:
    """Круг под замком: ночные шаги, место в окне, серии одного тайтла."""
    await _daily(now, titles_only)
    if await asyncio.to_thread(skip_traffic.room, now) < episode.EPISODE_MAX:
        window = skip_traffic.window(now)
        if _said.get("limit") != window:
            _said["limit"] = window
            log.info("skip: traffic limit reached for the %s window", window[1])
        return _state("limit")
    kinds = tuple(kind for kind in skip_store.KINDS if episode.is_open(kind, now))
    items = await asyncio.to_thread(skip_queue.take, now, kinds, titles_only)
    if not items:
        return _state("idle")
    _state("running")
    await _title(items)
    return True


async def _daily(now: datetime, titles_only: frozenset[int] | None) -> None:
    """Ночью — новые серии тайтлов из «Смотрю» (раз за ночь); после ночи — уборка (раз в сутки)."""
    if skip_traffic.is_night(now) and _said.get("new") != now.date():
        _said["new"] = now.date()
        added = await asyncio.to_thread(skip_queue.add_new, now, titles_only)
        if added:
            log.info("skip: %s new episodes queued for the night", added)
    elif now.hour >= CLEAN_AFTER and _said.get("clean") != now.date():
        _said["clean"] = now.date()
        removed = await asyncio.to_thread(skip_queue.cleanup, now)
        if removed:
            log.info("skip: cleanup removed %s rows", removed)


async def _title(items: list[skip_queue.Item]) -> None:
    """Серии одного тайтла: список видео у источника один на заход, дальше — серия за серией, пока можно."""
    mal_id, now = items[0].group.mal_id, utc_now()
    try:
        videos = await titles.listing(mal_id)
    except net.Missing as exc:
        log.info("skip: anime %s dropped: %s", mal_id, exc)
        status["dropped"] += len(items)
        for item in items:
            await asyncio.to_thread(skip_queue.fail, item, now, True)
        return
    except Exception as exc:  # noqa: BLE001 — нет карточки, маршрута или ответа: попытка не удалась у всех серий
        log.info("skip: anime %s: no episode list (%s)", mal_id, type(exc).__name__)
        status["failed"] += len(items)
        for item in items:
            await asyncio.to_thread(skip_queue.fail, item, now)
        return
    firsts = titles.firsts(videos, mal_id)
    for item in items:
        _tell(time.monotonic())  # пока ищет — числа панели, не чаще раза в TICK
        now = utc_now()
        if not site_settings.skip_on(mal_id) or net.busy():
            return
        if await asyncio.to_thread(skip_traffic.room, now) < episode.EPISODE_MAX:
            return
        if episode.is_open(item.group.kind, now) and not await episode.run(item, videos, firsts):
            return
