"""
Числа колокольчика Anime Social в шапке (АП-Л4): новое в соцсети — сообщения, уведомления, заявки в друзья; кадр
{"type": "counters", …} — только во вкладки этого человека. Кого спрашивать, запрос и что значит отказ —
core/functions/session_counters.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Память — на человека: числа верны, пока у него всё время были вкладки (соцсеть шлёт события только о тех, кто «в сети»
у клиента, clients.md 9.2). Перерыв — память забыта, ответ запроса, начатого до него, не берётся. Поводы: события и
возврат на экран — через DELAY (changed), первая вкладка после перерыва и вкладка без памяти — сразу (joined, greet),
принятый снимок — догон всех (catch_up). Окно и пауза — повтор раз в RETRY; сбой — отступ человека; отказали все
сессии — кадр без чисел и повтор через REASK (session_counters). Без входа через соцсеть — ничего.
"""
from __future__ import annotations

import asyncio
import logging
from collections import OrderedDict
from typing import Any

from core.classes import as_health, as_sessions
from core.functions import session_counters

log = logging.getLogger("asoplay.realtime")

DELAY = 1.0
PARALLEL = 4
RETRY = 30.0
CACHE_MAX = 10_000

_memory: OrderedDict[int, dict[str, int]] = OrderedDict()  # человек → его числа
_pending: set[int] = set()   # нужен запрос: событие, перерыв, окно, пауза или сбой
_running: set[int] = set()   # у человека запрос в пути — второй не начинается
_epoch: dict[int, int] = {}  # номер перерыва человека, пока его запрос в пути: сменился — ответ не берётся
_timers: dict[int, asyncio.TimerHandle] = {}  # отложенный на DELAY запрос
_reask: dict[int, asyncio.TimerHandle] = {}  # отказали все: спросить снова, когда выйдет срок отказа
_due: dict[int, float] = {}  # повод во время запроса: следующий — не раньше этого времени цикла (повод + DELAY)
_retrying: list[bool] = [False]
_limit = asyncio.Semaphore(PARALLEL)


def frame(found: dict[str, int] | None) -> dict[str, Any]:
    """Кадр вкладкам человека; None — чисел нет (вкладки покажут колокольчик как до первого кадра)."""
    return {"type": "counters", **(found or {})}


def _cancel(user_id: int) -> None:
    """Снять таймеры человека и отменить их: брошенный сработал бы позже и снял таймер следующего всплеска."""
    for timers in (_timers, _reask):
        timer = timers.pop(user_id, None)
        if timer is not None:
            timer.cancel()


def forget(user_id: int) -> None:
    """Перерыв: числа человека больше не верны (первая вкладка после него, ушла последняя, событие без вкладок)."""
    _memory.pop(user_id, None)
    _pending.discard(user_id)
    _due.pop(user_id, None)
    session_counters.forget(user_id)
    _cancel(user_id)
    if user_id in _running:
        _epoch[user_id] = _epoch.get(user_id, 0) + 1


def _reask_later(hub: Any, user_id: int) -> None:
    """Вкладки есть, а все сессии отказали: спросить снова, когда выйдет ближайший срок отказа."""
    wait = session_counters.refused(user_id)
    if user_id in hub.by_user and wait is not None:
        _reask[user_id] = asyncio.get_running_loop().call_later(wait, _ask, hub, user_id)


def _ask(hub: Any, user_id: int) -> None:
    """Отметить человека и запустить запрос."""
    _pending.add(user_id)
    _kick(hub, user_id)


async def _refresh(hub: Any, user_id: int) -> None:
    """Запросы чисел человека, пока он отмечен: повод во время запроса — ещё один после ответа, не раньше DELAY."""
    try:
        while user_id in _pending:
            if (wait := _due.pop(user_id, 0.0) - asyncio.get_running_loop().time()) > 0:
                await asyncio.sleep(wait)  # повод пришёл во время прошлого запроса: соцсеть должна успеть его принять
            _pending.discard(user_id)
            live = session_counters.live(hub, user_id)
            if not live:
                return _reask_later(hub, user_id)  # вкладок нет — ничего; есть, но все сессии отказали — позже
            epoch = _epoch.get(user_id, 0)
            async with _limit:
                found, refused, failures = await asyncio.to_thread(session_counters.fetch, live)
            if _epoch.get(user_id, 0) != epoch or user_id not in hub.by_user:
                continue  # перерыв во время запроса: ответ не помнить и не слать; отметка перерыва — ещё круг
            session_counters.refused(user_id, refused)
            if found is None:
                if failures:  # спросили — сбой: отступ человека (session_counters.failed), запрос — таймером на срок
                    _pending.add(user_id)
                    wait = session_counters.failed(user_id, failures)
                    _timers[user_id] = asyncio.get_running_loop().call_later(wait, _kick, hub, user_id)
                elif len(refused) < len(live):  # окно или пауза: никого не спросили — догонит _retry
                    _pending.add(user_id)
                    _start_retry(hub)
                else:  # отказали все: старые числа не держать — кадр без чисел, переспросить через REASK
                    if _memory.pop(user_id, None) is not None:
                        await hub._to_people([user_id], frame(None))
                    _reask_later(hub, user_id)
                return
            session_counters.answered(user_id)
            changed = _memory.get(user_id) != found
            _memory[user_id] = found  # сверх CACHE_MAX — самые давние вон
            _memory.move_to_end(user_id)
            while len(_memory) > CACHE_MAX:
                _memory.popitem(last=False)
            if changed:
                await hub._to_people([user_id], frame(found))
    except Exception:  # noqa: BLE001 — сломанный круг не роняет хаб: человек отмечен, догонит _retry
        log.exception("Could not refresh the Anime Social counters of %s", user_id)
        _pending.add(user_id)
        _start_retry(hub)
    finally:
        _running.discard(user_id)
        _epoch.pop(user_id, None)


def _kick(hub: Any, user_id: int) -> None:
    """Запрос человека, если он отмечен и запрос не в пути; во время отступа — таймером на его срок (события, догон)."""
    _cancel(user_id)
    if user_id in _pending and user_id not in _running:
        if (wait := session_counters.wait(user_id)) > 0:
            _timers[user_id] = asyncio.get_running_loop().call_later(wait, _kick, hub, user_id)
        else:
            _running.add(user_id)
            hub.spawn(_refresh(hub, user_id))


def changed(hub: Any, user_ids: list[int]) -> None:
    """Числа людей могли измениться (notify, account_state, возврат на экран): запрос через DELAY, всплеск — один."""
    if not as_sessions.enabled():
        return
    loop = asyncio.get_running_loop()
    for user_id in user_ids:
        if user_id not in hub.by_user:
            forget(user_id)  # событие о человеке без вкладок (пауза GRACE): память больше не верна
            continue
        _pending.add(user_id)
        _due[user_id] = loop.time() + DELAY
        if user_id not in _timers and user_id not in _running:
            _timers[user_id] = loop.call_later(DELAY, _kick, hub, user_id)


def joined(hub: Any, conn: Any) -> None:
    """Сразу после hub.join, до первого await: первая вкладка человека после перерыва (0 → 1) — память забыть и спросить
    сразу; запрос в пути начат до перерыва — его ответ не берётся, после него — ещё запрос."""
    if conn.user_id and as_sessions.enabled() and len(hub.by_user.get(conn.user_id, ())) == 1:
        forget(conn.user_id)
        _ask(hub, conn.user_id)


async def greet(hub: Any, conn: Any) -> None:
    """Вкладка вошедшего после hello: числа из памяти; ни памяти, ни запроса в пути (вытеснена) — спросить."""
    found = _memory.get(conn.user_id)
    if found is not None:
        await hub.send(conn, frame(found))
    elif as_sessions.enabled() and conn.user_id not in _running and conn.user_id not in _pending:
        _ask(hub, conn.user_id)


def left(hub: Any, user_id: int) -> None:
    """Вкладка закрылась: ушла последняя вкладка человека — его числа забыть."""
    if user_id and user_id not in hub.by_user:
        forget(user_id)


def catch_up(hub: Any) -> None:
    """Соцсеть приняла снимок после переподключения: события разрыва потеряны — догнать всех, у кого есть вкладки."""
    if not as_sessions.enabled():
        return
    _pending.update(hub.by_user)
    for user_id in list(_pending):
        _kick(hub, user_id)


def _start_retry(hub: Any) -> None:
    """Отмеченные ждут конца окна, паузы или сбоя: один фоновый догон на всех."""
    if not _retrying[0]:
        _retrying[0] = True
        hub.spawn(_retry(hub))


async def _retry(hub: Any) -> None:
    """Раз в RETRY секунд, пока есть отмеченные: окно закрыто — запросы им (не больше PARALLEL разом)."""
    try:
        while _pending:
            await asyncio.sleep(RETRY)
            if not as_health.down():
                for user_id in list(_pending):
                    _kick(hub, user_id)
    finally:
        _retrying[0] = False
