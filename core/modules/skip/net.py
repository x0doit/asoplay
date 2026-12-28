"""
Пропуск опенинга, фоновая задача: закачка клиентом плеера с пределами — на серию, на ответ и по времени.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запросы идут клиентом плеера (core/modules/player/client.py, _send): проверка хостов на каждом переходе, MSS 1400 у
Kodik. Тело читается кусками: в файл (sink) или в память; больше предела ответа или серии — Missing. Ответы сводятся
к тому, что делать очереди: Missing — серию бросить; Refused (403, 429) — источник стоит до следующего окна;
Unavailable — пути к источнику нет (закрытой части нет) — стоит до перезапуска; Busy — сеть нужна зрителям, серия
вернётся без попытки; Failed и сбои сети (FAILURES) — неудача, три подряд — источник стоит до следующего окна. В
текстах ошибок — только код ответа: в адресах источников подписи.
"""
from __future__ import annotations

import asyncio
import os
import time
from typing import Any, BinaryIO, Callable

import httpx

from core.classes import proxy_flow
from core.modules.player import client as player_client

BUSY_STEP = 1 << 20  # проверять нагрузку и видео зрителей каждый мегабайт закачки
LOAD = 4.0           # load average за минуту: выше — пауза
MBIT = 50.0          # Мбит/с видео зрителей через прокси за 10 с: от стольких — пауза


class Missing(Exception):
    """Серии не взять: нет её у источника, нет файла или списка, файл испорчен, больше предела серии."""


class Refused(Exception):
    """Источник отказал (403, 429): его очередь стоит до следующего окна."""


class Unavailable(Exception):
    """Пути к источнику нет (закрытая часть Kodik не установлена или сломана): его очередь стоит до перезапуска."""


class Busy(Exception):
    """Сеть нужна зрителям или сервер загружен: серия вернётся в очередь без попытки."""


class Failed(Exception):
    """Источник ответил ошибкой (не 403, 429 и не «нет такого») или не ответил по делу: неудача серии."""


FAILURES = (Failed, httpx.HTTPError, OSError, asyncio.TimeoutError)


def busy() -> bool:
    """Пора встать: сервер загружен (load average больше LOAD; где его нет — не загружен) или видео зрителей через
    прокси идёт от MBIT Мбит/с."""
    try:
        load = os.getloadavg()[0]
    except (AttributeError, OSError):
        load = 0.0
    return load > LOAD or proxy_flow.mbit(10) >= MBIT


class Budget:
    """Байты одной серии: used — сколько скачано (в трафик окна), больше cap — Missing; busy — пора ли встать
    (спрашивается каждые BUSY_STEP байт, через границы ответов: куски HLS меньше)."""

    def __init__(self, cap: int, busy: Callable[[], bool]) -> None:
        """Пустой счёт серии."""
        self.cap, self.busy, self.used, self._since = cap, busy, 0, 0

    def take(self, size: int) -> None:
        """Прибавить скачанное; больше предела серии — Missing; пора встать — Busy."""
        self.used += size
        if self.used > self.cap:
            raise Missing("over the episode limit")
        self._since += size
        if self._since >= BUSY_STEP:
            self._since = 0
            if self.busy():
                raise Busy()


def judge(status: int) -> None:
    """Код ответа источника → что делать очереди; 2xx — ничего."""
    if status in (403, 429):
        raise Refused(f"HTTP {status}")
    if status in (404, 410):
        raise Missing(f"HTTP {status}")
    if not 200 <= status < 300:
        raise Failed(f"HTTP {status}")


async def call(coro: Any) -> Any:
    """Вызов функции плеера, которая бросает HTTPStatusError на статус ошибки: статус → judge."""
    try:
        return await coro
    except httpx.HTTPStatusError as exc:
        judge(exc.response.status_code)
        raise


async def size(url: str, headers: dict[str, str]) -> int:
    """Длина файла по ответу на Range bytes=0-0 (206 и Content-Range …/N); тело не читается."""
    response = await player_client._send("GET", url, stream=True, headers={**headers, "Range": "bytes=0-0"})
    try:
        judge(response.status_code)
        total = response.headers.get("content-range", "").rpartition("/")[2]
        if response.status_code != 206 or not total.isdigit():
            raise Missing(f"no file length (HTTP {response.status_code})")
        return int(total)
    finally:
        await response.aclose()


async def fetch(url: str, headers: dict[str, str], budget: Budget, *, cap: int, want: int = 200,
                sink: BinaryIO | None = None, deadline: float | None = None) -> tuple[bytes, str]:
    """GET клиентом плеера: (тело, адрес после переходов); тело — в sink (тогда в ответе пусто) или в память. Статус не
    want — judge (или Failed); тело больше cap или серия больше предела — Missing; после deadline (time.monotonic) —
    TimeoutError; нагрузка или видео зрителей (budget.busy) — Busy."""
    response = await player_client._send("GET", url, stream=True, headers=headers)
    try:
        judge(response.status_code)
        if response.status_code != want:
            raise Failed(f"HTTP {response.status_code}")
        parts: list[bytes] = []
        got = 0
        async for chunk in response.aiter_bytes():
            got += len(chunk)
            budget.take(len(chunk))
            if got > cap:
                raise Missing("answer over its limit")
            if deadline is not None and time.monotonic() > deadline:
                raise TimeoutError("part over its time")
            if sink is None:
                parts.append(chunk)
            else:
                sink.write(chunk)
        return b"".join(parts), str(response.url)
    finally:
        await response.aclose()
