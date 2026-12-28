"""
Сторож сборки мусора: сборка поколения 2 дольше LIMIT_MS — одна строка WARNING в журнал (длительность, собрано,
неуборных, выделенных блоков — примерно число объектов, сколько полных сборок уже было).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Цикл событий у AsoPlay один на все запросы, и полная сборка на большой куче (кеши тайтлов, каталог) останавливает его
целиком, в том числе прокси видео: так видно, бывает ли это на проде и сколько длится. Обратный вызов gc.callbacks
лёгкий: на каждой сборке поколения 2 — две отметки времени, а строка журнала и sys.getallocatedblocks (счётчик, без
обхода объектов — gc.get_objects стоил бы ещё одну такую паузу) — только на долгой. Ставит core/worker.py до
uvicorn.Config.
"""
from __future__ import annotations

import gc
import logging
import sys
import time

log = logging.getLogger("asoplay.gc")
LIMIT_MS = 100.0
_clock = time.perf_counter  # часы сборок (проверки ставят свои)
_started: list[float] = []


def _on_gc(phase: str, info: dict) -> None:
    """Начало сборки поколения 2 — отметка; конец — длительность, и долгая — строка WARNING."""
    if info.get("generation") != 2:
        return
    if phase == "start":
        _started.append(_clock())
        return
    if not _started:
        return
    took = (_clock() - _started.pop()) * 1000
    if took >= LIMIT_MS:
        log.warning("GC generation 2 took %.0f ms: collected %d, uncollectable %d, allocated blocks %d, full "
                    "collections so far %d", took, info.get("collected", 0), info.get("uncollectable", 0),
                    sys.getallocatedblocks(), gc.get_stats()[2]["collections"])


def install() -> None:
    """Поставить сторожа в gc.callbacks — один раз."""
    if _on_gc not in gc.callbacks:
        gc.callbacks.append(_on_gc)
