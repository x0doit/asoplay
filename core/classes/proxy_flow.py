"""
Видео зрителей через прокси плеера: байты по секундам за последнюю минуту — скорость для паузы фоновых закачек.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Тело медиа /player/proxy (core/modules/player/fetch.py, stream_body) прибавляет сюда каждый кусок; свой поиск
опенинга по звуку (core/modules/skip/job.py) спрашивает скорость за окно и встаёт, пока она не ниже порога. Счёт —
этого процесса и только из цикла событий, поэтому без замков: зрители идут через один процесс, при замене без простоя
— недолго через два.
"""
from __future__ import annotations

import collections
import time

KEEP = 60  # секунд истории

now = time.monotonic  # часы счёта (проверка подменяет)
_seconds: collections.deque[list[int]] = collections.deque()  # [секунда, байты] по возрастанию


def add(size: int) -> None:
    """Прибавить size байт к текущей секунде; старше KEEP — забыть."""
    second = int(now())
    if _seconds and _seconds[-1][0] == second:
        _seconds[-1][1] += size
        return
    _seconds.append([second, size])
    while _seconds[0][0] <= second - KEEP:
        _seconds.popleft()


def mbit(window: float = 10.0) -> float:
    """Средняя скорость за последние window секунд (от 1 до KEEP), Мбит/с."""
    window = max(1.0, min(float(window), KEEP))
    edge = now() - window
    return sum(size for second, size in _seconds if second >= edge) * 8 / window / 1e6
