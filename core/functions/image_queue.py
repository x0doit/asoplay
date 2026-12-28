"""
Очередь тайтлов наполнения картинок (core/functions/image_fill.py): тайтл — один раз, пока он в очереди или в работе;
взять — первый, чьё время пришло (Job.after); ночные — из очереди, когда окно кончилось.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
from __future__ import annotations

import asyncio
import collections
import contextlib
import time
from typing import NamedTuple


class Job(NamedTuple):
    """Тайтл в очереди: banner — известный баннер ("" — его нет, None — спросить AniList); night — из ночного окна;
    after — не раньше этого времени (Unix); tries — попыток, кончившихся его собственным сбоем; skip — его адреса
    с окончательным отказом (403, 4xx, не растровая): повтор их не качает."""

    mal_id: int
    poster: str
    banner: str | None = None
    night: bool = False
    after: float = 0.0
    tries: int = 0
    skip: frozenset[str] = frozenset()


_queue: collections.deque[Job] = collections.deque()
_titles: set[int] = set()  # тайтлы в очереди или в работе
_wake = asyncio.Event()


def add(job: Job) -> bool:
    """Тайтл — в конец очереди; уже там или в работе — нет."""
    if job.mal_id in _titles:
        return False
    _titles.add(job.mal_id)
    _queue.append(job)
    _wake.set()
    return True


def queued() -> int:
    """Сколько тайтлов в очереди."""
    return len(_queue)


def drop_night() -> int:
    """Окно кончилось: ночные тайтлы — из очереди (без отметки следующая ночь возьмёт их снова)."""
    kept = [job for job in _queue if not job.night]
    gone = [job.mal_id for job in _queue if job.night]
    _queue.clear()
    _queue.extend(kept)
    _titles.difference_update(gone)
    return len(gone)


def put_back(job: Job) -> None:
    """Тайтл ждёт своего времени — снова в конец очереди (он всё ещё её)."""
    _queue.append(job)
    _wake.set()


def done(mal_id: int) -> None:
    """Тайтл ушёл из работы."""
    _titles.discard(mal_id)


def waiting(now: float) -> bool:
    """Все тайтлы очереди ждут своего времени (и очередь не пуста)."""
    return bool(_queue) and all(job.after > now for job in _queue)


async def take() -> Job:
    """Следующий тайтл, чьё время пришло; таких нет — ждать нового или ближайшего времени."""
    while True:
        now = time.time()
        for _ in range(len(_queue)):
            job = _queue.popleft()
            if job.after <= now:
                return job
            _queue.append(job)
        _wake.clear()
        waits = [job.after - now for job in _queue]
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(_wake.wait(), min(waits) if waits else None)
