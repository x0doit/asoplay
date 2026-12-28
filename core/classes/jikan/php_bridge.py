"""
Запуск встроенного Jikan: bridge.php в отдельном процессе PHP — проверка, адрес страницы MAL, разбор HTML.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Нужен PHP >= 8.4.4 (AV_JIKAN_PHP или OSPanel) и зависимости Composer в core/classes/jikan/php/vendor. Задание
уходит в процесс JSON-ом через stdin, ответ приходит JSON-ом из stdout; stderr идёт только в журнал и в ответ
наружу не попадает. Каталог (core/classes/jikan/catalog.py) зовёт call через модуль. Страница больше BIG байт
(персонажи One Piece — 10,6 МБ HTML) разбирается по одному, с памятью и сроком по её размеру (limits).
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import math
import os
import shutil
import subprocess
import time
from pathlib import Path

from fastapi import HTTPException

from core.config import config

log = logging.getLogger("asoplay.catalog")
_BRIDGE = Path(__file__).with_name("php") / "bridge.php"
_php: str | None = None
_workers = asyncio.Semaphore(4)
_big = asyncio.Semaphore(1)  # большие разборы — по одному, поверх общих четырёх
BIG = 4_000_000
# Пик памяти PHP (Zend) при разборе — около 13,4 байта на байт HTML: 136 МиБ на 10,6 МБ персонажей One Piece (замер
# 28.12). DOM libxml в memory_limit не входит, процесс больше пика Zend
PEAK_PER_BYTE = 13.4


def _php_binary() -> str:
    """Путь к PHP: AV_JIKAN_PHP, иначе PHP 8.4 или 8.5 из OSPanel (на Windows), иначе php из PATH. Найденный
    запоминается; нет PHP — 503."""
    global _php
    if _php:
        return _php
    explicit = config.jikan_php()
    candidates = [explicit] if explicit else []
    if not explicit and os.name == "nt":
        root = config.ospanel_dir()
        candidates += [str(root / "modules/PHP-8.4/php.exe"), str(root / "modules/PHP-8.5/php.exe")]
    if not explicit:
        candidates += [shutil.which("php") or ""]
    for candidate in candidates:
        resolved = shutil.which(candidate) if candidate else None
        if resolved:
            _php = resolved
            return _php
    raise HTTPException(503, "Embedded catalog requires PHP >= 8.4.4 (AV_JIKAN_PHP)")


def limits(size: int) -> tuple[str, float]:
    """memory_limit и срок разбора HTML в size байт: до BIG — 128M и 8 секунд; больше — запас ×2,5 к пику
    (PEAK_PER_BYTE) шагом 16 МиБ и ещё 1,5 секунды на каждый миллион байт сверх BIG."""
    memory = max(128, math.ceil(2.5 * PEAK_PER_BYTE * size / 2**24) * 16)
    return f"{memory}M", 8 + max(0, size - BIG) * 1.5 / 1_000_000


async def call(payload: dict, *, size: int = 0) -> dict:
    """Задание bridge.php в отдельном процессе: JSON в stdin, JSON из stdout, до четырёх процессов сразу; size —
    размер HTML разбора, память и срок по нему (limits), больше BIG — по одному и строкой в журнал. Нет PHP — 503,
    сбой парсера — 502 (stderr — только в журнал), дольше срока — процесс убит и TimeoutError."""
    if not (_BRIDGE.parent / "vendor/autoload.php").is_file():
        raise HTTPException(503, "Install embedded catalog dependencies in core/classes/jikan/php with Composer")
    memory, seconds = limits(size)
    async with (_big if size > BIG else contextlib.nullcontext()), _workers:
        started = time.monotonic()
        try:
            process = await asyncio.create_subprocess_exec(
                _php_binary(), "-d", "display_errors=stderr", "-d", f"memory_limit={memory}", str(_BRIDGE),
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}),
            )
        except OSError as exc:
            raise HTTPException(503, "Embedded PHP runtime unavailable") from exc
        try:
            out, err = await asyncio.wait_for(process.communicate(json.dumps(payload).encode()), seconds)
        except BaseException:
            if process.returncode is None:
                process.kill()
            await process.communicate()
            raise
        finally:
            if size > BIG:
                log.info("Big catalog page: %d bytes, parser exit %s after %.1f s, memory_limit %s", size,
                         process.returncode, time.monotonic() - started, memory)
        if process.returncode:
            # stderr is diagnostic only, never included in a public response.
            log.error("Jikan parser failed: %s", err.decode("utf-8", "replace")[:1000])
            raise HTTPException(502, "Embedded catalog parser failed")
        try:
            return json.loads(out)
        except ValueError as exc:
            raise HTTPException(502, "Invalid embedded parser response") from exc
