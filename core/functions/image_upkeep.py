"""
Уход за хранилищем картинок: когда их показывали, удаление и вытеснение сверх предела, сигнал панели.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Показ отмечает /proxy/img: ключ — в память (shown), раз в FLUSH секунд — одна вставка shown_at в базу. Между вставками
в памяти не больше SHOWN_MAX ключей: набралось — вставка сразу. Повторные просмотры из кеша браузера до сервера
не доходят, так что «показана» — значит, её взял хотя бы один новый браузер.

Удаление (remove) — сначала строки, потом файлы: закачка между ними не оставит файла без строки. Объём сверх
image_store.LIMIT — самые давно не показанные уходят до LOW (evict: сразу, когда запись вывела объём за предел, и в
суточной уборке core/functions/image_cleanup.py); проход отмечается в aviev_task_runs (image_evict). Изменения,
которые видны панели, — кадр соцсети admin_changed {tab: "images"} (announce). Функции с базой блокирующие: из цикла
событий — через asyncio.to_thread.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import threading
import time
from datetime import datetime
from typing import Any, Callable

from core.classes import image_store
from core.classes.clock import utc_now
from core.classes.db import connect

log = logging.getLogger("asoplay.images")

FLUSH = 600.0
SHOWN_MAX = 100_000
ANNOUNCE = 60.0
_PAGE = 500

_shown: set[str] = set()
_wake: asyncio.Event | None = None
_tasks: list[asyncio.Task] = []
_evicting = threading.Lock()
_announced = [0.0]  # когда последний раз ушёл кадр панели (monotonic)


def shown(key: str) -> None:
    """Картинку взяли: ключ — в память до вставки; набралось SHOWN_MAX — вставка сразу."""
    _shown.add(key)
    if len(_shown) >= SHOWN_MAX and _wake is not None:
        _wake.set()


def _in(values: list[Any]) -> str:
    """Заполнители %s для SQL «IN (…)»."""
    return ", ".join(["%s"] * len(values))


def write_shown(keys: list[str]) -> None:
    """shown_at = сейчас у этих ключей, пачками."""
    now = utc_now()
    with connect() as conn:
        cur = conn.cursor()
        for start in range(0, len(keys), 1000):
            part = keys[start:start + 1000]
            cur.execute(f"UPDATE aviev_image_store SET shown_at = %s WHERE img_key IN ({_in(part)})", (now, *part))
        conn.commit()


async def flush() -> int:
    """Вставить накопленные показы; ответ — сколько ключей. Набор меняется только в цикле событий, поэтому
    забираем его здесь, а не в потоке вставки."""
    global _shown
    if not _shown:
        return 0
    keys, _shown = sorted(_shown), set()
    await asyncio.to_thread(write_shown, keys)
    return len(keys)


def remove(rows: list[tuple[Any, ...]]) -> int:
    """Удалить картинки (ключ, тип, …): сначала строки, потом файлы; ответ — сколько строк удалено."""
    if not rows:
        return 0
    keys = [row[0] for row in rows]
    with connect() as conn:
        conn.cursor().execute(f"DELETE FROM aviev_image_store WHERE img_key IN ({_in(keys)})", keys)
        conn.commit()
    for key, content_type, *_ in rows:
        with contextlib.suppress(OSError, KeyError):
            image_store.file_of(key, content_type).unlink()
    return len(keys)


def record_run(name: str, started: datetime, processed: int) -> None:
    """Отметка прохода в aviev_task_runs: панель видит последнюю уборку и после перезапуска."""
    with connect() as conn:
        conn.cursor().execute(
            "INSERT INTO aviev_task_runs (name, started_at, finished_at, processed) VALUES (%s, %s, %s, %s)"
            " ON DUPLICATE KEY UPDATE started_at = VALUES(started_at), finished_at = VALUES(finished_at),"
            " processed = VALUES(processed)", (name, started, utc_now(), processed))
        conn.commit()


def evict(target: int = image_store.LOW) -> int:
    """Объём больше target — уходят самые давно не показанные, пока он не станет не больше; ответ — сколько ушло.
    Уборка уже идёт в другом потоке — 0."""
    if not _evicting.acquire(blocking=False):
        return 0
    gone, started = 0, utc_now()
    try:
        current = image_store.load_total()
        while current is not None and current > target:
            with connect() as conn:
                cur = conn.cursor()
                cur.execute("SELECT img_key, type, bytes FROM aviev_image_store ORDER BY shown_at LIMIT %s", (_PAGE,))
                rows = cur.fetchall()
            batch, freed = [], 0
            for row in rows:
                if current - freed <= target:
                    break
                batch.append(row)
                freed += int(row[2])
            if not batch:
                break
            gone += remove(batch)
            current = image_store.load_total()
    finally:
        _evicting.release()
    if gone:
        log.info("Image store over its limit: %s images removed, %s bytes left", gone, current)
        record_run("image_evict", started, gone)
        announce(force=True)
    return gone


def _evict_soon() -> None:
    """Запись вывела объём за предел: уборка в своём потоке, запрос её не ждёт."""
    threading.Thread(target=lambda: _quietly(evict), name="image-evict", daemon=True).start()


def _quietly(job: Callable[[], Any]) -> None:
    """Сбой уборки — в журнал; следующая запись или ночь попробуют снова."""
    try:
        job()
    except Exception:  # noqa: BLE001
        log.exception("Image store upkeep failed")


def announce(*, force: bool = False) -> None:
    """Кадр соцсети admin_changed {tab: "images"}: панель перечитает сводку. Не чаще раза в ANNOUNCE секунд, кроме
    force (смена состояния наполнения, уборка); из любого потока. Соединения нет — кадр не нужен."""
    now = time.monotonic()
    if not force and now - _announced[0] < ANNOUNCE:
        return
    _announced[0] = now
    from core.functions import realtime  # хаб и соединение с соцсетью; хранилище — ниже realtime
    realtime.hub.later_from_thread(0, _send)


def _send() -> None:
    """Отправить кадр (в цикле хаба)."""
    from core.functions import realtime
    if not realtime.hub.social.send({"type": "admin_changed", "tab": "images"}):
        log.debug("No Anime Social link for admin_changed images")


async def _loop() -> None:
    """Раз в FLUSH секунд (или когда набралось SHOWN_MAX) — вставка показов."""
    while True:
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(_wake.wait(), FLUSH)
        _wake.clear()
        try:
            await flush()
        except Exception:  # noqa: BLE001 — показы этих минут потеряны, следующие запишутся
            log.exception("Could not write image shows")


async def startup() -> None:
    """Вставка показов по расписанию и уборка по объёму после записи (из core/lifecycle.py; суточную уборку запускает
    core/functions/image_cleanup.py)."""
    global _wake
    image_store.over_limit = _evict_soon
    _wake = asyncio.Event()
    _tasks.append(asyncio.create_task(_loop()))


async def shutdown() -> None:
    """Остановить расписание и вставить то, что накопилось."""
    for task in _tasks:
        task.cancel()
    await asyncio.gather(*_tasks, return_exceptions=True)
    _tasks.clear()
    try:
        await flush()
    except Exception:  # noqa: BLE001
        log.exception("Could not write image shows at shutdown")
