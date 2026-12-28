"""
Суточный проход по расписанию — общий такт уборки хранилища картинок (core/functions/image_cleanup.py) и правила
30 дней (core/functions/lists_sweep.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Проход — сразу при старте (догнать пропущенный), потом в каждый слот. Такт — не реже TICK, решение и сон — от одного
«сейчас»: сон идёт по монотонным часам, решение — по настенным, и ранний подъём иначе принял бы вчерашний слот и
проспал сутки; поздний подъём (машина стояла, часы шагнули) запускает проход сразу. Слот закрыт, когда проход прошёл
или за этот слот уже был (ответ None). BUSY — проход идёт в другом процессе: повтор на следующем такте, сбоем не
считается. Сбой — трассировка в журнал и повтор на следующем такте, но GIVE_UP сбоев подряд за слот закрывают его до
следующего (строка WARNING): постоянная беда — папка без прав, сломанная таблица — иначе повторялась бы 144 раза в
сутки.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime
from typing import Any, Awaitable, Callable

TICK = 600.0
BUSY = "busy"  # ответ прохода: он идёт в другом процессе — слот не закрыт, повтор на следующем такте
GIVE_UP = 3


async def run(what: str, log: logging.Logger, attempt: Callable[[datetime], Awaitable[Any]],
              last_slot: Callable[[datetime], datetime], seconds_to_next: Callable[[datetime], float],
              clock: Callable[[], datetime], sleep: Callable[[float], Awaitable[Any]] | None = None) -> None:
    """Расписание прохода what до отмены задачи: attempt(now) — сам проход (BUSY, None или итог), last_slot и
    seconds_to_next — его слоты, clock — настенные часы UTC, sleep — сон (в проверках — свой)."""
    done, failed = None, (None, 0)  # закрытый слот; (слот, сбоев в нём подряд)
    while True:
        now = clock()
        slot = last_slot(now)
        if slot != done:
            try:
                if await attempt(now) != BUSY:
                    done = slot
            except Exception:  # noqa: BLE001 — сбой прохода не роняет сервер и не отменяет следующий
                failed = (slot, failed[1] + 1 if failed[0] == slot else 1)
                log.exception("%s failed (%s in a row for the slot %s)", what, failed[1], slot)
                if failed[1] >= GIVE_UP:
                    log.warning("%s gives up until the next slot: %s failures in a row for the slot %s",
                                what, failed[1], slot)
                    done = slot
        await (sleep or asyncio.sleep)(min(TICK, seconds_to_next(now)))
