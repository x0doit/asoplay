"""
Пропуск опенинга: общий кусок звука двух отпечатков Chromaprint.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Отпечаток — ряд 32-битных чисел (ffmpeg `-f chromaprint -fp_format raw`), точка через STEP с (1365 отсчётов при
11025 Гц). Сдвиг одного ряда относительно другого ищется голосованием: одинаковые числа в обоих рядах голосуют за
разницу своих мест; числа, которые повторяются чаще MAX_HITS раз (тишина, ровный фон), не голосуют. На нескольких
лучших сдвигах точка «совпала», если числа различаются не больше чем на MAX_BITS бит из 32. Общий кусок — самый
длинный ряд совпадений, где разрыв не длиннее MAX_GAP с, а сам ряд — от MIN_LEN до MAX_LEN с; его края уточняются за
строгим рядом (extend). Числа подобраны и проверены на прогонах 25.12 (шаги 1, 2 и проверка TSAFE).
"""
from __future__ import annotations

import array
import sys
from collections import Counter
from dataclasses import dataclass

STEP = 1365 / 11025
MAX_BITS = 6
MAX_GAP = 3.5
MIN_LEN = 20.0
MAX_LEN = 150.0
MAX_HITS = 8
MIN_VOTES = 8
TOP = 3
EXT_TAU = 13.0  # край за строгим рядом: у чужого звука в среднем 16 бит разницы, у песни под репликами — 9–13
EXT_REACH = 20.0  # насколько далеко за строгим рядом искать край, с


@dataclass(frozen=True)
class Common:
    """Общий кусок: начало и конец в точках ряда a, сдвиг (место в b = место в a + shift), доля совпавших точек."""
    start: int
    end: int
    shift: int
    share: float

    @property
    def seconds(self) -> float:
        """Длина куска, с."""
        return (self.end - self.start) * STEP


def from_raw(data: bytes) -> array.array:
    """Отпечаток из вывода ffmpeg `-fp_format raw`: 32-битные числа в порядке байтов little-endian."""
    prints = array.array("I")
    prints.frombytes(data[:len(data) - len(data) % 4])
    if sys.byteorder != "little":
        prints.byteswap()
    return prints


def shifts(a: array.array, b: array.array, top: int = TOP) -> list[tuple[int, int]]:
    """Лучшие сдвиги (shift, голоса): одинаковые числа голосуют за разницу мест; соседние сдвиги (±2) — один."""
    where: dict[int, list[int]] = {}
    for j, value in enumerate(b):
        where.setdefault(value, []).append(j)
    votes: Counter[int] = Counter()
    for i, value in enumerate(a):
        hits = where.get(value)
        if hits and len(hits) <= MAX_HITS:
            for j in hits:
                votes[j - i] += 1
    picked: list[tuple[int, int]] = []
    for shift, count in votes.most_common():
        if count < MIN_VOTES or len(picked) == top:
            break
        if all(abs(shift - other) > 2 for other, _ in picked):
            picked.append((shift, count))
    return picked


def run(a: array.array, b: array.array, shift: int, min_len: float = MIN_LEN,
        max_len: float | None = MAX_LEN) -> Common | None:
    """Самый длинный ряд совпадений на сдвиге (разрывы до MAX_GAP с); короче min_len или длиннее max_len — None
    (max_len None — без верхнего предела)."""
    gap = round(MAX_GAP / STEP)
    lo, hi = max(0, -shift), min(len(a), len(b) - shift)
    best: tuple[int, int, int] | None = None
    start = last = -1
    hits = 0
    for i in range(lo, hi):
        if (a[i] ^ b[i + shift]).bit_count() > MAX_BITS:
            continue
        if start < 0 or i - last > gap:
            start, hits = i, 0
        last, hits = i, hits + 1
        if best is None or last - start > best[1] - best[0]:
            best = (start, last, hits)
    if best is None:
        return None
    s, e, n = best
    found = Common(s, e, shift, n / max(1, e - s + 1))
    return found if found.seconds >= min_len and (max_len is None or found.seconds <= max_len) else None


def extend(a: array.array, b: array.array, c: Common, tau: float = EXT_TAU, reach: float = EXT_REACH) -> Common:
    """Края общего куска за строгим рядом. Песня под репликами отличается сильнее MAX_BITS, но в среднем заметно
    меньше 16 бит у чужого звука. Край — максимум накопленной суммы (tau − ошибка) от строгого края наружу, не дальше
    reach с; чужой звук сумму роняет."""
    s, limit = c.shift, round(reach / STEP)
    edges = []
    for start, stop, step in ((c.start - 1, max(-s, 0, c.start - limit) - 1, -1),
                              (c.end + 1, min(len(a), len(b) - s, c.end + limit + 1), 1)):
        best_at, best, acc = start - step, 0.0, 0.0
        for k in range(start, stop, step):
            acc += tau - (a[k] ^ b[k + s]).bit_count()
            if acc > best:
                best, best_at = acc, k
        edges.append(best_at)
    return Common(edges[0], edges[1], s, c.share)


def common(a: array.array, b: array.array, min_len: float = MIN_LEN, max_len: float | None = MAX_LEN,
           grow: bool = True) -> Common | None:
    """Общий кусок двух отпечатков: лучший по длине среди лучших сдвигов; grow — с краями за строгим рядом."""
    found = [c for shift, _votes in shifts(a, b) if (c := run(a, b, shift, min_len, max_len)) is not None]
    if not found:
        return None
    best = max(found, key=lambda c: c.end - c.start)
    return extend(a, b, best) if grow else best
