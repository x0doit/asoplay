"""
Расписание наполнения хранилища картинок: тайтлы, которые парсер записал или обновил, — сразу, остальное — ночью.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Включает AV_IMG_FILL=1 (прод). Раз в POLL секунд — тайтлы aviev_title_pages, записанные после прошлого опроса,
которые ждут наполнения (без отметки «наполнен» или с другим постером, без скрытых). Каждую ночь в окне WINDOW (UTC) —
все такие тайтлы пачками по image_titles.BATCH, баннеры — одним запросом на пачку (AniList не ответил — каждый тайтл
спросит сам), новая пачка — когда в очереди меньше _AHEAD тайтлов. Окно кончилось — ночные тайтлы из очереди уходят:
без отметки их возьмёт следующая ночь. Тайтлы делает очередь (core/functions/image_fill.py) в своём темпе; уборка
хранилища идёт сама по себе (core/functions/image_cleanup.py).
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta

from core.classes.clock import utc_now
from core.config import config
from core.functions import image_fill, image_pace, image_queue, image_titles
from core.functions.image_queue import Job, add
from core.functions.image_pace import ANILIST, GAP

log = logging.getLogger("asoplay.images")

POLL = 300.0
WINDOW = ((0, 30), (5, 0))  # UTC: с 00:30 до 05:00
_AHEAD = 100

_tasks: list[asyncio.Task] = []


async def poll_once(since: datetime) -> datetime:
    """Тайтлы, записанные после since и ждущие наполнения, — в очередь; ответ — отметка для следующего опроса."""
    for mal_id, poster, at in await asyncio.to_thread(image_titles.changed, since):
        add(Job(mal_id, poster))
        since = max(since, at)
    return since


async def _poll() -> None:
    """Раз в POLL секунд — один опрос; сбой — следующий опрос возьмёт те же тайтлы."""
    since = utc_now()
    while True:
        await asyncio.sleep(POLL)
        try:
            since = await poll_once(since)
        except Exception as exc:  # noqa: BLE001
            log.warning("Image fill could not read new titles: %s", type(exc).__name__)


def in_window(now: datetime) -> bool:
    """Идёт ли ночное окно наполнения."""
    (h1, m1), (h2, m2) = WINDOW
    return (h1, m1) <= (now.hour, now.minute) < (h2, m2)


def to_window(now: datetime, *, current: bool = True) -> float:
    """Секунд до начала окна: идёт — 0 (current) или до следующего, завтрашнего."""
    if current and in_window(now):
        return 0.0
    start = now.replace(hour=WINDOW[0][0], minute=WINDOW[0][1], second=0, microsecond=0)
    return ((start if start > now else start + timedelta(days=1)) - now).total_seconds()


async def _batch(rows: list[tuple[int, str]]) -> None:
    """Пачка ночных тайтлов — в очередь с баннерами одним запросом; AniList не ответил — баннер спросит сам тайтл."""
    known: dict[int, str] | None = None
    if not image_pace.paused(ANILIST):
        await image_pace.pace(ANILIST, GAP)
        try:
            known = await image_titles.banners([mal_id for mal_id, _ in rows])
        except image_titles.SourceDown:
            known = None
    for mal_id, poster in rows:
        add(Job(mal_id, poster, None if known is None else known.get(mal_id, ""), night=True))


async def night_pass() -> None:
    """Одна ночь: тайтлы, ждущие наполнения, пачками, пока окно идёт; кончилось — ночные тайтлы из очереди."""
    after = 0
    while in_window(utc_now()):
        if image_queue.queued() >= _AHEAD:
            await asyncio.sleep(30)
            continue
        rows = await asyncio.to_thread(image_titles.missing, after)
        if not rows:
            break
        await _batch(rows)
        after = rows[-1][0]
    while in_window(utc_now()) and image_queue.queued():
        await asyncio.sleep(30)
    image_queue.drop_night()


async def _night() -> None:
    """Ждать окна, пройти ночь, ждать следующего окна."""
    while True:
        await asyncio.sleep(to_window(utc_now()))
        try:
            await night_pass()
        except Exception:  # noqa: BLE001 — следующая ночь начнёт снова
            log.exception("Image fill night pass failed")
        await asyncio.sleep(to_window(utc_now(), current=False))


async def startup() -> None:
    """Очередь, опрос тайтлов и ночное окно (из core/lifecycle.py); без AV_IMG_FILL=1 — ничего."""
    if not config.img_fill() or _tasks:
        return
    image_fill.start()
    _tasks.extend(asyncio.create_task(job()) for job in (_poll, _night))


async def shutdown() -> None:
    """Остановить расписание и очередь."""
    for task in _tasks:
        task.cancel()
    await asyncio.gather(*_tasks, return_exceptions=True)
    _tasks.clear()
    await image_fill.stop()
