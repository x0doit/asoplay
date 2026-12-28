"""
Когда идёт стирание тех, кого Anime Social удалила насовсем (проход — core/functions/erasures.py): поводы и сутки.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Поводы — каждое подключение к соцсети (snapshot_ok) и её сигнал account_erased (core/functions/realtime_social.py):
soon() — проход по курсору в своём потоке. Раз в сутки в AT — полный проход (daily_slots, отметка в aviev_task_runs
только за дошедший до конца). Все проходы этого процесса идут по одному (_running): повод во время любого из них, и
суточного тоже, даёт ещё один по курсору после него; проход в другом процессе (BUSY) — повтор через RETRY секунд. До
startup() и после shutdown() поводы ничего не делают: проверки, которые шлют хабу snapshot_ok, настоящего прохода не
откроют. Поэтому core.py зовёт startup() раньше realtime.startup(): первое же подключение к соцсети — уже повод.
AsoPlay без ключей соцсети — суточный слот закрывается тихо: её людей здесь не бывает.
"""
from __future__ import annotations

import asyncio
import logging
import threading
from datetime import datetime, timedelta
from typing import Any

from core.classes import as_api
from core.classes.clock import utc_now
from core.classes.db import connect
from core.functions import daily_slots, erasures
from core.functions.daily_slots import BUSY

log = logging.getLogger("asoplay.erasures")

AT = (4, 30)    # суточный полный проход, UTC
RETRY = 60.0    # секунд до повтора, если проход шёл в другом процессе
_started = threading.Event()
_running = threading.Lock()   # проход в этом процессе — один
_again = threading.Event()    # повод пришёл во время прохода
_tasks: list[asyncio.Task] = []


def soon() -> None:
    """Повод для прохода по курсору: в своём потоке; проход уже идёт — ещё один после него."""
    if not _started.is_set():
        return
    if not _running.acquire(blocking=False):
        _again.set()
        return
    try:
        threading.Thread(target=_drain, name="erasures", daemon=True).start()
    except BaseException as exc:
        _running.release()  # поток не поднялся — замок не держим вечно; повод повторит следующий или сутки
        if not isinstance(exc, Exception):
            raise
        log.exception("Could not start an erasure pass")


def _drain() -> None:
    """Проходы по курсору, пока во время них приходят поводы; сбой — в журнал, следующий повод повторит."""
    busy = False
    try:
        while _started.is_set():
            _again.clear()
            try:
                busy = erasures.run_pass() == BUSY
            except Exception:  # noqa: BLE001 — сбой базы: курсор на последнем успехе, повтор по следующему поводу
                log.exception("Erasure pass failed")
            if busy or not _again.is_set():
                break
    finally:
        _running.release()
    if busy:  # проход в другом процессе: повод не теряем — повтор позже
        timer = threading.Timer(RETRY, soon)
        timer.daemon = True
        timer.start()
    elif _again.is_set():  # повод пришёл между проверкой и освобождением
        soon()


def last_slot(now: datetime) -> datetime:
    """Последнее назначенное время суточного прохода, не позже now."""
    slot = now.replace(hour=AT[0], minute=AT[1], second=0, microsecond=0)
    return slot if slot <= now else slot - timedelta(days=1)


def seconds_to_next(now: datetime) -> float:
    """Сколько ждать до следующего суточного прохода."""
    return (last_slot(now) + timedelta(days=1) - now).total_seconds()


def run_daily(now: datetime | None = None) -> dict[str, Any] | str | None:
    """Суточный полный проход, если за последний слот его ещё не было: None — уже был (или соцсети нет); BUSY — идёт
    другой проход или соцсеть не ответила (повтор на следующем такте); иначе итог прохода, а в aviev_task_runs —
    отметка."""
    now = now or utc_now()
    if not as_api.configured():
        return None
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT started_at, finished_at FROM aviev_task_runs WHERE name = %s", (erasures.NAME,))
        row = cur.fetchone()
    if row and row[1] is not None and row[0] >= last_slot(now):
        return None
    if not _running.acquire(blocking=False):
        return BUSY
    try:
        result = erasures.run_pass(full=True)
    finally:
        _running.release()
        if _again.is_set():  # повод во время суточного прохода
            soon()
    if result == BUSY or not result["complete"]:
        return BUSY
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("INSERT INTO aviev_task_runs (name, started_at, finished_at, processed) VALUES (%s, %s, %s, %s)"
                    " ON DUPLICATE KEY UPDATE started_at = VALUES(started_at), finished_at = VALUES(finished_at),"
                    " processed = VALUES(processed)", (erasures.NAME, now, utc_now(), result["people"]))
        conn.commit()
    return result


async def startup() -> None:
    """Поводы и суточный проход — с этого момента (из core/lifecycle.py); первый суточный — сразу, если за слот его
    не было."""
    erasures._stop.clear()
    _started.set()
    if not _tasks:
        _tasks.append(asyncio.create_task(daily_slots.run(
            "Erasures", log, lambda now: asyncio.to_thread(run_daily, now), last_slot, seconds_to_next, clock=utc_now)))


async def shutdown() -> None:
    """Поводы больше не берутся; идущий проход закончит человека, на котором стоит."""
    _started.clear()
    erasures._stop.set()
    for task in _tasks:
        task.cancel()
    await asyncio.gather(*_tasks, return_exceptions=True)
    _tasks.clear()
