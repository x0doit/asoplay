"""
Прокси плеера, часть: проба CDN Kodik (/player/cdn-check) — один ответ о хосте на всех.

Автор: Чепела Даниэль Максимович.

Страница Kodik ждёт ответа пробы до 10 с, прежде чем выбрать CDN. Ответ — о хосте (путь /test/… у каждой страницы
свой), поэтому он общий: «работает» (2xx) и сетевой сбой держатся TTL = 5 минут. 4xx и 5xx приходят быстро и могут
касаться пути одной страницы — их не держим. Пока проверка идёт, новые пробы ждут её ответа: одна задача на всех,
обрыв запроса одной страницы её не отменяет. Ответ лежит и в core/config/cache/kodik_cdn_probe.json (выпуск эту папку
не трогает): первая проба после старта берёт свежий ответ из файла. Файл читается один раз, пишется после каждой
проверки, чей ответ держим, — через tmp со своим у процесса именем и os.replace; диск — в потоке.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import secrets
import time
from pathlib import Path
from typing import Any

import httpx

from core.config import config
from core.modules.player import client as player_client

log = logging.getLogger("asoplay.player_proxy")

TTL = 300.0  # срок ответа, с


class _Probe:
    """Ответ, который держим, и его время (time.time()), идущая проверка, файл ответа."""

    def __init__(self, path: Path) -> None:
        """path — файл ответа."""
        self.path = path
        self.answer: dict[str, Any] | None = None
        self.at = 0.0
        self.flight: asyncio.Task | None = None
        self.loaded = False  # файл уже прочитан после старта

    def fresh(self) -> dict[str, Any] | None:
        """Копия ответа, если ему меньше TTL; иначе None."""
        if self.answer is None or not 0 <= time.time() - self.at < TTL:
            return None
        return dict(self.answer)


_probe = _Probe(config.CACHE_DIR / "kodik_cdn_probe.json")


async def answer(url: str, headers: dict[str, str]) -> dict[str, Any]:
    """Ответ пробы {available, upstream_status, reason}: свежий — из памяти, иначе одна проверка на всех ждущих; адрес
    и заголовки — первой пробы. Непредвиденная ошибка проверки — у всех ждущих, в память она не идёт."""
    probe = _probe
    fresh = probe.fresh()
    if fresh is not None:
        return fresh
    if probe.flight is None or probe.flight.done():
        probe.flight = asyncio.create_task(_check(probe, url, headers))
    return dict(await asyncio.shield(probe.flight))


async def _check(probe: _Probe, url: str, headers: dict[str, str]) -> dict[str, Any]:
    """Первая проверка после старта сначала читает файл; нет в нём свежего ответа — проба, её 2xx или сетевой сбой —
    в память и в файл."""
    if not probe.loaded:
        probe.loaded = True
        saved = await asyncio.to_thread(_read, probe.path)
        if saved is not None and 0 <= time.time() - saved[0] < TTL:
            probe.at, probe.answer = saved
            return dict(probe.answer)
    result = await _probe_once(url, headers)
    if result["available"] or result["reason"] == "network":
        probe.at, probe.answer = time.time(), result
        await asyncio.to_thread(_write, probe.path, probe.at, result)
    return result


async def _probe_once(url: str, headers: dict[str, str]) -> dict[str, Any]:
    """Одна проба с сервера: без переходов, тело не качаем. Сбой сети — reason «network», не 2xx — «upstream_http»."""
    available, upstream_status, reason, upstream = False, None, None, None
    try:
        # Проба одного известного хоста, а не ещё один прокси общего назначения
        upstream = await player_client._send_hop("GET", url, stream=True, timeout=httpx.Timeout(10.0),
                                                 headers=headers)
        upstream_status = upstream.status_code
        available = 200 <= upstream_status < 300
        if not available:
            reason = "upstream_http"
    except httpx.HTTPError as exc:
        reason = "network"
        log.info("Kodik CDN probe unavailable: %s", type(exc).__name__)
    finally:
        if upstream is not None:
            await upstream.aclose()
    return {"available": available, "upstream_status": upstream_status, "reason": reason}


def _read(path: Path) -> tuple[float, dict[str, Any]] | None:
    """(время, ответ) из файла; нет файла или он испорчен — None."""
    try:
        data = json.loads(path.read_bytes())
        return float(data["at"]), {key: data[key] for key in ("available", "upstream_status", "reason")}
    except (OSError, ValueError, TypeError, KeyError):
        return None


def _write(path: Path, at: float, result: dict[str, Any]) -> None:
    """Ответ в файл: tmp со своим у процесса именем (pid и случайный хвост), потом os.replace. Сбой — строка в журнал,
    ответ странице не страдает."""
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_bytes(json.dumps({"at": at, **result}).encode("utf-8"))
        os.replace(tmp, path)
    except OSError as exc:
        log.info("Kodik CDN probe answer not saved: %s", type(exc).__name__)
        with contextlib.suppress(OSError):
            tmp.unlink(missing_ok=True)
