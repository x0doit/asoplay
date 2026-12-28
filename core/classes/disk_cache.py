"""
Кеш апстримов на диске: запись — тело и .meta (время, тип, код) в core/config/cache, ключ — sha1 от метода, адреса,
параметров и тела.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Читает и пишет core/classes/http_cache.py (cached_fetch); имена отсюда берут через него (http_cache.cache_get,
cache_put, cache_key, cache_drop). Ошибка записи или удаления — только в журнал: кеш не роняет ответ.
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import secrets
import time
from hashlib import sha1
from pathlib import Path
from typing import Any

from core.config import config

log = logging.getLogger("asoplay.proxies")

config.CACHE_DIR.mkdir(exist_ok=True)


def _cache_path(key: str) -> Path:
    """Файл записи кеша: core/config/cache/<первые два знака ключа>/<ключ>."""
    return config.CACHE_DIR / key[:2] / key


def cache_get(key: str, ttl: float) -> tuple[bytes, str, int] | None:
    """Запись кеша моложе ttl секунд: (тело, тип, код); нет или испорчена — None."""
    p = _cache_path(key)
    meta = p.with_suffix(".meta")
    if not p.exists() or not meta.exists():
        return None
    try:
        record = json.loads(meta.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if time.time() - record.get("ts", 0) > ttl:
        return None
    try:
        return p.read_bytes(), record.get("ct", "application/octet-stream"), int(record.get("status", 200))
    except OSError:
        return None


def _cache_get_any(key: str) -> tuple[bytes, str, int] | None:
    """Запись кеша любой давности — для отдачи устаревших данных при сбое апстрима."""
    return cache_get(key, float("inf"))


def replace_file(path: Path, data: bytes) -> None:
    """Файл целиком: запись в tmp со своим у процесса именем (pid и случайный хвост), потом os.replace. Два процесса
    при замене без простоя пишут один ключ — записи не перемешаются, читатель не увидит половину. Сбой — OSError."""
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    except OSError:
        with contextlib.suppress(OSError):
            tmp.unlink(missing_ok=True)
        raise


def cache_put(key: str, body: bytes, content_type: str, status: int = 200) -> None:
    """Записать ответ в кеш: тело и .meta со временем, типом и кодом; ошибка записи — только в журнал."""
    p = _cache_path(key)
    p.parent.mkdir(parents=True, exist_ok=True)
    try:
        replace_file(p, body)
        replace_file(p.with_suffix(".meta"),
                     json.dumps({"ts": time.time(), "ct": content_type, "status": status}).encode("utf-8"))
    except OSError as exc:
        log.debug("cache write failed: %s", exc)


def cache_key(method: str, url: str, params: dict | None = None, body: Any = None) -> str:
    """Ключ кеша: sha1 от метода, адреса, параметров и тела запроса."""
    norm = (
        f"{method.upper()}|{url}|"
        f"{json.dumps(params, sort_keys=True) if params else ''}|"
        f"{json.dumps(body, sort_keys=True) if body is not None else ''}"
    )
    return sha1(norm.encode("utf-8")).hexdigest()


def cache_drop(key: str) -> bool:
    """Удалить запись дискового кеша. True — она была."""
    path = _cache_path(key)
    found = False
    for item in (path, path.with_suffix(".meta")):
        try:
            item.unlink()
            found = True
        except FileNotFoundError:
            pass
        except OSError as exc:
            log.warning("cache drop failed: %s", exc)
    return found
