"""
Фоновые сборки списков тайтлов каталога: одна задача на одинаковый запрос, не больше SCANS сразу. Её ждут через
shield, и таймаут ответа её не отменяет: список дособирается в фоне, а его страницы MAL ложатся в кеш
(core/classes/jikan/pages.py) — повтор запроса дождётся той же задачи или прочтёт кеш. Мест нет — запрос собирает
список сам, как раньше. Ошибка сборки доходит ровно до одного запроса: до ждавших её, а если ждавших нет (они уже
получили 503) — до следующего запроса того же ключа в пределах FAILED_TTL секунд; иначе зависшая страница MAL давала
бы «готовим» без конца. Отменённая сборка ошибки не оставляет.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Зовёт core/classes/jikan/catalog.py: fetch — answer, его shutdown — здешний.
"""
from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from functools import partial

SCANS = 2
FAILED_TTL = 60
_scans: dict[str, asyncio.Task] = {}
_waiting: dict[asyncio.Task, int] = {}  # сборка → сколько запросов ждут её сейчас
_failed: dict[str, tuple[BaseException, float]] = {}  # ключ → ошибка сборки, которую никто не ждал, и когда она упала


async def shutdown() -> None:
    """Отменить идущие сборки, дождаться их и забыть ошибки упавших."""
    tasks = list(_scans.values())
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    _failed.clear()


async def answer(key: str, build: Callable[[], Awaitable[dict]], timeout: float) -> dict:
    """Ответ сборки key не дольше timeout: ошибка сборки, которую никто не ждал, — один раз; сборка идёт — ждать её;
    её нет и место есть — завести, мест нет — собрать в самом запросе. Дольше timeout — TimeoutError, а фоновая
    сборка идёт дальше."""
    failed = _failed.pop(key, None)
    if failed is not None and time.monotonic() - failed[1] <= FAILED_TTL:
        raise failed[0]
    task = _scans.get(key)
    if task is None and len(_scans) < SCANS:
        task = _scans[key] = asyncio.create_task(build())
        task.add_done_callback(partial(_finished, key))
    if task is None:
        return await asyncio.wait_for(build(), timeout)
    _waiting[task] = _waiting.get(task, 0) + 1
    try:
        return await asyncio.wait_for(asyncio.shield(task), timeout)
    finally:
        left = _waiting.pop(task) - 1
        if left:
            _waiting[task] = left


def _finished(key: str, done: asyncio.Task) -> None:
    """Сборка кончилась: убрать её и забрать исключение — без «never retrieved». Упала, не отменена, и её никто не
    ждёт (_finished стоит в колбэках раньше shield ждущих — они ещё учтены) — ошибка ждёт следующего запроса
    FAILED_TTL секунд; ошибки старше — прочь."""
    _scans.pop(key, None)
    if done.cancelled() or done.exception() is None or _waiting.get(done):
        return
    now = time.monotonic()
    for old in [k for k, (_, at) in _failed.items() if now - at > FAILED_TTL]:
        del _failed[old]
    _failed[key] = (done.exception(), now)
