"""
Суточная уборка хранилища картинок — всегда, наполнение заранее (core/functions/image_fill.py) тут ни при чём.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Каждый день в AT (UTC), а после простоя — сразу при старте: сначала вставка накопленных показов (image_upkeep.flush:
иначе картинку, взятую в последние минуты, уборка удалила бы по старому shown_at), потом картинки, которых EXPIRE
не брали, файлы без строки и брошенные *.tmp старше TMP_AGE (их оставляет убитый процесс) и объём сверх предела
(image_upkeep.evict). Проход по папкам трогает только имена хранилища (две hex-цифры папки, ключ и тип файла) — даже
если AV_IMG_DIR указан не туда, чужое не удаляется; на каждую папку — свежий снимок таблицы, а файл моложе начала
прохода не трогается: строка у настоящего файла появляется раньше него, молодой файл без строки — гонка, а не сирота.

Раз в сутки: замок GET_LOCK и отметка aviev_task_runs (NAME, processed — удалено по сроку) — после перезапуска та же
ночь не повторяется, а панель видит последнюю уборку (last). Такт, слот и потолок сбоев — core/functions/daily_slots.py.
Отметки «тайтл наполнен» уборка не трогает: ночь такой тайтл не возвращает, показ скачает картинку сам.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from core.classes import image_store
from core.classes.clock import utc_now
from core.classes.db import connect
from core.config import config
from core.functions import daily_slots, image_upkeep
from core.functions.daily_slots import BUSY

log = logging.getLogger("asoplay.images")

_tasks: list[asyncio.Task] = []

NAME = "image_cleanup"
AT = (0, 30)
EXPIRE = timedelta(days=90)
TMP_AGE = 3600.0
_PAGE = 500
_FOLDER = re.compile(r"^[0-9a-f]{2}$")
_FILE = re.compile(r"^([0-9a-f]{64})\.(?:jpg|webp|png|gif|avif)$")
_TMP = re.compile(r"^[0-9a-f]{64}\.(?:jpg|webp|png|gif|avif)\.[0-9a-f]{8}\.tmp$")


def last_slot(now: datetime) -> datetime:
    """Последнее назначенное время уборки, не позже now."""
    slot = now.replace(hour=AT[0], minute=AT[1], second=0, microsecond=0)
    return slot if slot <= now else slot - timedelta(days=1)


def _expired() -> int:
    """Картинки, которых EXPIRE не брали: строки и файлы."""
    gone = 0
    while True:
        with connect() as conn:
            cur = conn.cursor()
            cur.execute("SELECT img_key, type FROM aviev_image_store WHERE shown_at < %s LIMIT %s",
                        (utc_now() - EXPIRE, _PAGE))
            rows = cur.fetchall()
        gone += image_upkeep.remove(rows)
        if len(rows) < _PAGE:
            return gone


def _known(cur: Any, keys: list[str]) -> set[str]:
    """Какие из ключей есть в таблице."""
    found: set[str] = set()
    for start in range(0, len(keys), 1000):
        part = keys[start:start + 1000]
        cur.execute(f"SELECT img_key FROM aviev_image_store WHERE img_key IN ({', '.join(['%s'] * len(part))})", part)
        found |= {row[0] for row in cur.fetchall()}
    return found


def _orphans() -> int:
    """Проход по папкам хранилища: файлы без строки и *.tmp старше TMP_AGE; ответ — сколько удалено."""
    root, started, removed = config.img_dir(), time.time(), 0
    folders = sorted(p for p in root.iterdir() if _FOLDER.match(p.name) and not p.is_symlink() and p.is_dir()) \
        if root.is_dir() else []
    with connect() as conn:
        for folder in folders:
            conn.commit()  # снимок таблицы — свежий на каждую папку: строки, записанные во время прохода, видны
            removed += _folder(conn.cursor(), folder, started)
    return removed


def _folder(cur: Any, folder: Path, started: float) -> int:
    """Одна папка: файлы хранилища без строки, старше начала прохода, и его *.tmp старше TMP_AGE; ответ — сколько
    удалено. Чужие имена не трогаются; файл, который пропал между чтением папки и stat, пропускается."""
    removed, files = 0, {}
    with os.scandir(folder) as entries:
        for entry in entries:
            with contextlib.suppress(OSError):
                if not entry.is_file(follow_symlinks=False):
                    continue
                if _TMP.match(entry.name):
                    if entry.stat().st_mtime < started - TMP_AGE:
                        os.unlink(entry.path)
                        removed += 1
                    continue
                found = _FILE.match(entry.name)
                if found and found.group(1)[:2] == folder.name and entry.stat().st_mtime < started:
                    files.setdefault(found.group(1), []).append(entry.path)
    for key in set(files) - _known(cur, sorted(files)):
        for path in files[key]:
            with contextlib.suppress(OSError):
                os.unlink(path)
                removed += 1
    return removed


def run_once(now: datetime | None = None) -> dict[str, int] | str | None:
    """Уборка, если за последний слот её ещё не было; ответ — сколько удалено. None — за этот слот уборка уже прошла;
    BUSY — она идёт в другом процессе. Пропуск — строка в журнал со временем слота."""
    now = now or utc_now()
    lock = f"asoplay:{NAME}"
    with connect(own=True) as conn:  # GET_LOCK — своё соединение мимо пула: замок уходит вместе с ним
        cur = conn.cursor()
        cur.execute("SELECT GET_LOCK(%s, 0)", (lock,))
        if (cur.fetchone() or (0,))[0] != 1:
            log.info("Image store cleanup skipped: another process holds the lock (slot %s)", last_slot(now))
            return BUSY
        try:
            cur.execute("SELECT started_at, finished_at FROM aviev_task_runs WHERE name = %s", (NAME,))
            row = cur.fetchone()
            if row and row[1] is not None and row[0] >= last_slot(now):
                log.info("Image store cleanup skipped: the slot %s was already done at %s", last_slot(now), row[0])
                return None
            expired, orphans = _expired(), _orphans()
            known = image_store.load_total()
            evicted = image_upkeep.evict() if known is not None and known > image_store.LIMIT else 0
            image_upkeep.record_run(NAME, now, expired)
        finally:
            with contextlib.suppress(Exception):  # соединение умерло — замок снят вместе с ним
                cur.execute("SELECT RELEASE_LOCK(%s)", (lock,))
    log.info("Image store cleanup: %s expired, %s orphan files, %s over the limit", expired, orphans, evicted)
    image_upkeep.announce(force=True)
    return {"expired": expired, "orphans": orphans, "evicted": evicted}


def seconds_to_next(now: datetime) -> float:
    """Сколько ждать до следующей уборки."""
    return (last_slot(now) + timedelta(days=1) - now).total_seconds()


async def _attempt(now: datetime) -> dict[str, int] | str | None:
    """Одна попытка: показы в базу, потом уборка (в потоке)."""
    await image_upkeep.flush()
    return await asyncio.to_thread(run_once, now)


async def daily() -> None:
    """Уборка сразу (догнать пропущенную), потом — каждый день в AT; перед ней — показы в базу (daily_slots.run)."""
    await daily_slots.run("Image store cleanup", log, _attempt, last_slot, seconds_to_next, clock=utc_now)


async def startup() -> None:
    """Суточная уборка — всегда, без наполнения (из core/lifecycle.py)."""
    if not _tasks:
        _tasks.append(asyncio.create_task(daily()))


async def shutdown() -> None:
    """Остановить суточную уборку."""
    for task in _tasks:
        task.cancel()
    await asyncio.gather(*_tasks, return_exceptions=True)
    _tasks.clear()


def _unix(value: datetime | None) -> int | None:
    """Время из базы (UTC) — в Unix-секунды."""
    return int(value.replace(tzinfo=timezone.utc).timestamp()) if value else None


def last() -> dict[str, Any]:
    """Последняя уборка и вытеснение для панели: {at, expired, evicted, evicted_at} (время — Unix или None)."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT name, finished_at, processed FROM aviev_task_runs WHERE name IN (%s, %s)",
                    (NAME, "image_evict"))
        rows = {name: (at, count) for name, at, count in cur.fetchall()}
    at, expired = rows.get(NAME, (None, 0))
    evicted_at, evicted = rows.get("image_evict", (None, 0))
    return {"at": _unix(at), "expired": int(expired or 0), "evicted": int(evicted or 0),
            "evicted_at": _unix(evicted_at)}
