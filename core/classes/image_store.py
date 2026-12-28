"""
Хранилище картинок /proxy/img на диске: файл на адрес без срока, строка о нём в базе, предел объёма.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Ключ — sha256 приведённого адреса (core/classes/image_proxy.py canonical), файл — <папка>/<2 знака>/<ключ>.<тип>
в config.img_dir() (на проде — вне папки сайта: копия отката при выкладке её не пакует). Срока свежести нет: источник
меняет картинку вместе с адресом, новый адрес — новый файл. Тип — по первым байтам, а не по заголовку хоста, и только
растровый (EXT): остальное не кладётся. При показе нужен только stat файла (find), база — новой записи. Файл
пустой длины (оборванная запись) считается отсутствующим.

Строка и файл — вместе: сначала строка, потом файл (запись в .tmp, fsync, замена целиком). Строка не записалась —
файла нет, а байты уходят только этому ответу, без кеша браузера (Stored.content).

Строка aviev_image_store — адрес, тип, байты, тайтл и вид, когда скачан и когда показан; по ней — объём, уборка
и удаление картинок тайтла (core/functions/image_upkeep.py) без обхода папки. Объём держится в памяти: первая запись
после запуска берёт SUM из таблицы, дальше каждая прибавляет свои байты; вышли за LIMIT — самые давно не показанные
уходят, пока не останется LOW (image_upkeep.evict). Функции блокирующие: из цикла событий — через asyncio.to_thread.
"""
from __future__ import annotations

import contextlib
import hashlib
import logging
import os
import secrets
import threading
from pathlib import Path
from typing import Callable, NamedTuple

from core.classes.clock import utc_now
from core.classes.db import connect
from core.config import config

log = logging.getLogger("asoplay.images")

LIMIT = 20 * 1024 ** 3  # 20 ГиБ
LOW = 18 * 1024 ** 3    # столько остаётся после уборки по объёму
EXT = {"image/jpeg": "jpg", "image/webp": "webp", "image/png": "png", "image/gif": "gif", "image/avif": "avif"}
KINDS = ("poster", "banner", "character", "other")

_total: int | None = None  # байт в хранилище; None — с запуска ещё не считали
_lock = threading.Lock()
over_limit: Callable[[], None] = lambda: None  # объём вышел за LIMIT; ставит image_upkeep.startup


class Stored(NamedTuple):
    """Картинка в хранилище: файл, тип и ключ; без файла (строка не записалась) — content: байты одного ответа."""

    path: Path | None
    content_type: str
    key: str
    content: bytes | None = None


def key_of(url: str) -> str:
    """Ключ картинки: sha256 приведённого адреса."""
    return hashlib.sha256(url.encode("utf-8")).hexdigest()


def file_of(key: str, content_type: str) -> Path:
    """Файл картинки в хранилище."""
    return config.img_dir() / key[:2] / f"{key}.{EXT[content_type]}"


def find(key: str) -> Stored | None:
    """Картинка по ключу; нет или пустой файл — None."""
    for content_type in EXT:
        path = file_of(key, content_type)
        with contextlib.suppress(OSError):
            if path.stat().st_size > 0:
                return Stored(path, content_type, key)
    return None


def sniff(content: bytes) -> str | None:
    """Тип картинки по первым байтам; не растровая из EXT — None."""
    if content[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if content[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if content[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return "image/webp"
    if content[4:12] in (b"ftypavif", b"ftypavis"):
        return "image/avif"
    return None


def put(url: str, content: bytes, *, mal_id: int | None = None, kind: str = "other") -> Stored | None:
    """Положить картинку: строка в базе, потом файл (.tmp, fsync, замена целиком), байты — в объём. Не растровая —
    None, ничего не пишется; строка не записалась — файла нет, байты — только этому ответу."""
    content_type = sniff(content)
    if content_type is None:
        return None
    key = key_of(url)
    path = file_of(key, content_type)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{secrets.token_hex(4)}.tmp")
    try:
        with open(tmp, "wb") as file:
            file.write(content)
            file.flush()
            os.fsync(file.fileno())  # после падения машины — не пустой файл с годовым кешем
        old = _record(key, url, content_type, len(content), mal_id, kind if kind in KINDS else "other")
        if old is None:
            return Stored(None, content_type, key, content)
        os.replace(tmp, path)
    finally:
        with contextlib.suppress(OSError):
            tmp.unlink()
    for other in EXT:  # тот же адрес прежде отдавал другой тип — старый файл не нужен
        if other != content_type:
            with contextlib.suppress(OSError):
                file_of(key, other).unlink()
    _grow(len(content) - old)
    return Stored(path, content_type, key)


def _record(key: str, url: str, content_type: str, size: int, mal_id: int | None, kind: str) -> int | None:
    """Строка картинки; ответ — байты прежнего файла с этим ключом (0 — новый). Тайтл и вид «other» не затирают
    известных. Сбой базы — в журнал и None."""
    now = utc_now()
    try:
        with connect() as conn:
            cur = conn.cursor()
            cur.execute("SELECT bytes FROM aviev_image_store WHERE img_key = %s", (key,))
            row = cur.fetchone()
            cur.execute(
                "INSERT INTO aviev_image_store (img_key, url, type, bytes, mal_id, kind, fetched_at, shown_at)"
                " VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON DUPLICATE KEY UPDATE type = VALUES(type),"
                " bytes = VALUES(bytes), fetched_at = VALUES(fetched_at), shown_at = VALUES(shown_at),"
                " mal_id = COALESCE(VALUES(mal_id), mal_id), kind = IF(VALUES(kind) = 'other', kind, VALUES(kind))",
                (key, url[:1000], content_type, size, mal_id, kind, now, now))
            conn.commit()
            return int(row[0]) if row else 0
    except Exception:  # noqa: BLE001 — без строки картинка уходит одному ответу, без файла
        log.exception("Could not record image %s", key[:12])
        return None


def tag(key: str, mal_id: int, kind: str) -> None:
    """Картинка уже лежала, а наполнение знает, чья она: тайтл и вид — в её строку."""
    with connect() as conn:
        conn.cursor().execute("UPDATE aviev_image_store SET mal_id = %s, kind = %s WHERE img_key = %s",
                              (mal_id, kind, key))
        conn.commit()


def total() -> int | None:
    """Объём хранилища, если он уже посчитан."""
    with _lock:
        return _total


def load_total() -> int | None:
    """Посчитать объём по таблице; сбой базы — None (объём остаётся неизвестным, а не нулём)."""
    global _total
    try:
        with connect() as conn:
            cur = conn.cursor()
            cur.execute("SELECT COALESCE(SUM(bytes), 0) FROM aviev_image_store")
            counted = int(cur.fetchone()[0])
    except Exception:  # noqa: BLE001
        log.exception("Could not count the image store")
        return None
    with _lock:
        _total = counted
    return counted


def _grow(delta: int) -> None:
    """Прибавить запись к объёму; объём ещё не известен — посчитать; вышли за LIMIT — over_limit (уборку до LOW
    назначает core/functions/image_upkeep.py, запрос, который положил картинку, её не ждёт)."""
    global _total
    with _lock:
        if _total is not None:
            _total += delta
        known = _total
    if known is None:
        known = load_total()
    if known is not None and known > LIMIT:
        over_limit()
