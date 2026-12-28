"""
Общий список видео тайтла у своего источника (Е6): одно чтение на всех, кто открыл тайтл за TTL.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

/src/episodes (core/api/sections/sources/search.py) у своего источника брал список видео тайтла на каждый запрос; у
oldyummy это все серии со всеми озвучками одним ответом (у «Ван-Пис» 5,1 МБ). Теперь список лежит по ключу (источник,
id тайтла у источника) TTL секунд от начала запроса к источнику, а одинаковые запросы, пока он идёт, ждут его же:
задача одна на ключ, ждут её через shield — уход одного зрителя не отменяет её другим. Хранится сырой список: ключи
серий каждый запрос получает свои (native_sources.episodes_from), иначе ключи, вытесненные из sources раньше списка,
давали бы 410. Круг новых серий (core/functions/new_episodes_source.py) читает источник сам, мимо этого списка, и
кладёт прочитанное сюда (store) до кадра страницам и рассылки: страница, перечитавшая серии после кадра, и человек из
уведомления видят новую серию без запроса к источнику. Список, начатый раньше, не затирает начатый позже. Пустой
список и сбой не хранятся: следующий запрос спросит источник снова, а устаревший список при сбое не отдаётся. Тайтлов
не больше LIMIT: при записи уходят просроченные, а сверх предела — самый старый по началу запроса, кроме нового.
Остановка сервера (core/lifecycle.py) — shutdown до закрытия клиентов источников. Склейка частей тайтла
(core/functions/title_parts.py) берёт отсюда списки частей, у yummy_anime — его сырой список видео тайтла.
"""
from __future__ import annotations

import asyncio
import time
from functools import partial
from typing import Any, Awaitable, Callable

TTL = 120.0
LIMIT = 64

now = time.monotonic  # часы списка: начало запроса к источнику и возраст (проверка подменяет)
_lists: dict[tuple[str, str], tuple[float, list]] = {}  # (источник, id тайтла) → (начало запроса, список видео)
_pending: dict[tuple[str, str], asyncio.Task] = {}  # идущий запрос к источнику по ключу


def _key(source: str, title_id: Any) -> tuple[str, str]:
    """Ключ списка: id тайтла — строкой (у поиска и у круга он из одного разбора, но вид не важен)."""
    return source, str(title_id)


def store(source: str, title_id: Any, videos: list, started: float) -> None:
    """Положить список видео тайтла, запрос за которым начат в started (по now). Пустой — нет; лежит список, начатый
    позже, — нет. Затем уходят просроченные, а сверх LIMIT — самые старые по началу запроса, кроме нового."""
    if not videos:
        return
    key = _key(source, title_id)
    held = _lists.get(key)
    if held is not None and held[0] > started:
        return
    _lists[key] = (started, videos)
    moment = now()
    for old in [k for k, (at, _) in _lists.items() if moment - at >= TTL and k != key]:
        del _lists[old]
    while len(_lists) > LIMIT:
        del _lists[min((k for k in _lists if k != key), key=lambda k: _lists[k][0])]


async def shared(source: str, title_id: Any, fetch: Callable[[], Awaitable[list]]) -> list:
    """Список видео тайтла: свежий (моложе TTL) — сразу; идёт запрос за ним — ждать его же; иначе новый запрос
    fetch() одной задачей на ключ. Сбой запроса получают все, кто его ждал; он не хранится."""
    key = _key(source, title_id)
    held = _lists.get(key)
    if held is not None and now() - held[0] < TTL:
        return held[1]
    task = _pending.get(key)
    if task is None:
        task = _pending[key] = asyncio.create_task(_fetch(key, fetch))
        task.add_done_callback(partial(_done, key))
    return await asyncio.shield(task)


async def _fetch(key: tuple[str, str], fetch: Callable[[], Awaitable[list]]) -> list:
    """Запрос к источнику и запись прочитанного с его началом."""
    started = now()
    videos = await fetch()
    store(*key, videos, started)
    return videos


def _done(key: tuple[str, str], task: asyncio.Task) -> None:
    """Запрос закончился: ключ свободен для следующего; исключение забрано — ждавших могло не остаться."""
    if _pending.get(key) is task:
        del _pending[key]
    if not task.cancelled():
        task.exception()


async def shutdown() -> None:
    """Остановка сервера: идущие запросы — отменить и дождаться, списки — забыть."""
    tasks = list(_pending.values())
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    _pending.clear()
    _lists.clear()
