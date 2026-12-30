"""
Память рабочего процесса на Linux (glibc): не больше двух куч на все потоки, раз в 10 минут свободное возвращается
серверу, раз в час — строка о памяти в журнал.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Разборы каталога, списков и картинок идут в пуле потоков, и glibc заводит потокам свои кучи (arena): каждая дорастает
до самого крупного своего разбора, а освобождённое остаётся в ней и серверу не возвращается. start() зовёт
core/lifecycle.py первой строкой startup(), до первых потоков: предел куч glibc считает один раз, когда процессу
впервые нужна девятая куча, и M_ARENA_MAX, заданный позже, молча не действует. Настройка одна — mallopt(M_ARENA_MAX,
2): главная куча и одна на все потоки; mallopt вернул не 1 — одна строка WARNING, процесс работает дальше с кучами по
умолчанию. Порогов mmap и возврата (M_MMAP_THRESHOLD, M_TRIM_THRESHOLD, M_TOP_PAD, M_MMAP_MAX) модуль не задаёт: свой
порог выключает подстройку glibc, и крупная картинка стоит процессору вдвое-впятеро дороже. Поток asoplay-memory ждёт
на своём Event по EVERY секунд и зовёт malloc_trim(0); каждый LINE_EVERY-й раз — строка INFO: RssAnon процесса до и
после, длительность возврата и выделенные блоки Python (sys.getallocatedblocks — счётчик без обхода объектов, как у
core/classes/gc_watch.py). libc — через ctypes.CDLL: на время вызова GIL отпущен. stop() зовёт shutdown(): Event,
поток гаснет, ожидание не дольше JOIN секунд. Не Linux — модуль ничего не делает. Импорты только стандартные: файл
запускается сам по себе (проверка в контейнере Linux).
"""
from __future__ import annotations

import ctypes
import logging
import sys
import threading
import time
from typing import Any

log = logging.getLogger("asoplay.memory")
M_ARENA_MAX = -8  # номер настройки mallopt (malloc.h glibc)
ARENA_MAX = 2  # куч: главная и одна на все потоки
EVERY = 600.0  # секунд между возвратами памяти
LINE_EVERY = 6  # строка в журнал — каждый шестой возврат, раз в час
JOIN = 5.0  # секунд stop() ждёт поток

_stop: threading.Event | None = None  # Event идущего потока: у каждого старта свой
_thread: threading.Thread | None = None


def _libc() -> Any:
    """glibc процесса через ctypes.CDLL (вызов отпускает GIL) с типами mallopt и malloc_trim."""
    libc = ctypes.CDLL("libc.so.6")
    libc.mallopt.argtypes = [ctypes.c_int, ctypes.c_int]
    libc.mallopt.restype = ctypes.c_int
    libc.malloc_trim.argtypes = [ctypes.c_size_t]
    libc.malloc_trim.restype = ctypes.c_int
    return libc


def rss_anon() -> int | None:
    """RssAnon процесса в МиБ из /proc/self/status; не читается — None."""
    try:
        with open("/proc/self/status", encoding="ascii", errors="replace") as fh:
            for line in fh:
                if line.startswith("RssAnon:"):
                    return int(line.split()[1]) // 1024
    except (OSError, ValueError, IndexError):
        return None
    return None


def start(libc: Any = None) -> bool:
    """Предел куч glibc и поток возврата памяти — первой строкой старта процесса. Не Linux (и libc не дан) — ничего;
    libc — подставная из проверок. True — поток идёт."""
    global _thread, _stop
    if libc is None:
        if not sys.platform.startswith("linux"):
            return False
        try:
            libc = _libc()
        except (OSError, AttributeError) as exc:
            log.warning("memory: glibc not loaded (%s): no limits and no trim", exc)
            return False
    arenas = libc.mallopt(M_ARENA_MAX, ARENA_MAX)
    if arenas == 1:
        log.info("memory: glibc arenas at most %d, malloc_trim every %.0f s", ARENA_MAX, EVERY)
    else:
        log.warning("memory: mallopt arena max -> %s, not 1: glibc keeps its default arena limit", arenas)
    if _thread is not None and _thread.is_alive():
        return True
    _stop = threading.Event()
    _thread = threading.Thread(target=_run, args=(libc, _stop), name="asoplay-memory", daemon=True)
    _thread.start()
    return True


def _run(libc: Any, stop_event: threading.Event) -> None:
    """Поток: раз в EVERY секунд malloc_trim(0), каждый LINE_EVERY-й раз — строка INFO; stop_event — стоп."""
    turn = 0
    while not stop_event.wait(EVERY):
        turn += 1
        line = turn % LINE_EVERY == 0
        before = rss_anon() if line else None
        began = time.perf_counter()
        try:
            libc.malloc_trim(0)
        except Exception:  # noqa: BLE001
            log.exception("memory: malloc_trim failed, the trim thread stops")
            return
        took = (time.perf_counter() - began) * 1000
        if line:
            after = rss_anon()
            log.info("memory: RssAnon %s -> %s MiB after malloc_trim (%.0f ms), allocated blocks %d",
                     "?" if before is None else before, "?" if after is None else after, took,
                     sys.getallocatedblocks())


def stop() -> None:
    """Погасить поток возврата памяти (Event) и дождаться его не дольше JOIN секунд; потока нет — ничего."""
    global _thread, _stop
    thread, event, _thread, _stop = _thread, _stop, None, None
    if event is not None:
        event.set()
    if thread is not None:
        thread.join(JOIN)
