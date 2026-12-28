"""
Пропуск опенинга: MP4 серии — точные диапазоны байтов звука окон начала и конца по таблицам moov.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Без сети: байты приходят от обвязки. Её порядок:
1. верхние боксы — заголовок (16 байт) по смещению, box_header; у mdat берётся только заголовок, остальные боксы
   (moov — до 8 МБ) — целиком; дальше — смещение + размер;
2. windows(moov, начало данных mdat) — диапазоны байтов звука окон (с запасом PAD с по краям) и время окон;
3. закачка диапазонов, файл полной длины на диске (верхние боксы и диапазоны на своих местах, остальное — пусто),
   ffmpeg с диска: начало — `-t HEAD`, конец — `-ss tail_start`.
У файла с moov в начале это ≈ moov + доля окон от размера. Файл чужой, поэтому числа из него ограничены: записи
таблиц — своим боксом, чанки в stsc — по порядку, сэмплов — MAX_SAMPLES, timescale — не ноль. Испорченное —
ValueError.
"""
from __future__ import annotations

import bisect
import struct
from dataclasses import dataclass

from core.functions.skip.neighbours import HEAD, TAIL

PAD = 5.0  # с запаса по краям окна
MAX_SAMPLES = 2_000_000  # сэмплов звука: около 12 ч AAC при 48 кГц (по 1024 отсчёта); больше — файл испорчен


@dataclass(frozen=True)
class Plan:
    """Окна MP4: длина звуковой дорожки, длина окна начала, начало окна конца, диапазоны байтов [lo, hi) по
    порядку файла (начало, конец; пустые выброшены)."""
    duration: float
    head_s: float
    tail_start: float
    ranges: list[tuple[int, int]]


def box_header(head: bytes, pos: int, total: int) -> tuple[bytes, int, int]:
    """Заголовок верхнего бокса по смещению pos (head — до 16 байт оттуда): (тип, размер, длина заголовка)."""
    if len(head) < 8:
        raise ValueError("broken MP4 box")
    size, kind = struct.unpack_from(">I4s", head)
    hlen = 8
    if size == 1:
        if len(head) < 16:
            raise ValueError("broken MP4 box")
        size, hlen = struct.unpack_from(">Q", head, 8)[0], 16
    elif size == 0:
        size = total - pos
    if size < hlen:
        raise ValueError("broken MP4 box")
    return kind, size, hlen


def _children(data: bytes, start: int, end: int):
    """Дочерние боксы [start, end): (тип, начало содержимого, конец)."""
    pos = start
    while pos + 8 <= end:
        size, kind = struct.unpack_from(">I4s", data, pos)
        hlen = 8
        if size == 1:
            size, hlen = struct.unpack_from(">Q", data, pos + 8)[0], 16
        elif size == 0:
            size = end - pos
        if size < hlen:
            return
        yield kind, pos + hlen, min(pos + size, end)
        pos += size


def _box(data: bytes, start: int, end: int, *path: bytes) -> tuple[int, int]:
    """Первый бокс по пути типов внутри [start, end)."""
    for kind, s, e in _children(data, start, end):
        if kind == path[0]:
            return (s, e) if len(path) == 1 else _box(data, s, e, *path[1:])
    raise ValueError(f"no {path[0]!r} box")


def audio_samples(moov: bytes) -> tuple[list[float], list[int], list[int], float]:
    """Звуковая дорожка: начала сэмплов (с), их смещения и размеры в файле, длина дорожки (с)."""
    for kind, s, e in _children(moov, 0, len(moov)):
        if kind != b"trak":
            continue
        mdia = _box(moov, s, e, b"mdia")
        hdlr = _box(moov, *mdia, b"hdlr")
        if moov[hdlr[0] + 8:hdlr[0] + 12] != b"soun":
            continue
        mdhd = _box(moov, *mdia, b"mdhd")
        scale = struct.unpack_from(">I", moov, mdhd[0] + (20 if moov[mdhd[0]] == 1 else 12))[0]
        if not scale:
            raise ValueError("zero timescale")
        return _table(moov, _box(moov, *mdia, b"minf", b"stbl"), scale)
    raise ValueError("no audio track")


def _table(m: bytes, stbl: tuple[int, int], scale: int) -> tuple[list[float], list[int], list[int], float]:
    """Таблицы stbl (stsz, stts, stsc, stco или co64) → время, смещение и размер каждого сэмпла. Записи — в своём
    боксе, сэмплов в stsz — не больше MAX_SAMPLES, времён в stts — не больше сэмплов, чанки в stsc — по порядку
    (first от 1 и не убывает): иначе ValueError."""
    def table(kind: bytes, size: int) -> tuple[int, int]:
        """Начало записей таблицы kind (по size байт) и их число; за свой бокс записи не выходят, иначе ValueError."""
        s, e = _box(m, *stbl, kind)
        count = struct.unpack_from(">I", m, s + 4)[0]
        if s + 8 + size * count > e:
            raise ValueError(f"{kind.decode()} longer than its box")
        return s + 8, count

    def entries(kind: bytes, width: int) -> list[tuple]:
        """Записи таблицы kind: по width 32-битных чисел."""
        pos, count = table(kind, 4 * width)
        return [struct.unpack_from(">" + "I" * width, m, pos + 4 * width * i) for i in range(count)]

    s, e = _box(m, *stbl, b"stsz")
    fixed, count = struct.unpack_from(">II", m, s + 4)
    if count > MAX_SAMPLES:
        raise ValueError("too many samples")
    if not fixed and s + 12 + 4 * count > e:
        raise ValueError("stsz longer than its box")
    sizes = [fixed] * count if fixed else list(struct.unpack_from(f">{count}I", m, s + 12))
    times, clock = [], 0
    for run, delta in entries(b"stts", 2):
        if len(times) + run > count:
            raise ValueError("stts longer than stsz")
        for _ in range(run):
            times.append(clock / scale)
            clock += delta
    code = "I" if any(kind == b"stco" for kind, _s, _e in _children(m, *stbl)) else "Q"
    pos, n = table(b"stco" if code == "I" else b"co64", struct.calcsize(">" + code))
    chunks = list(struct.unpack_from(f">{n}{code}", m, pos))
    runs = entries(b"stsc", 3) + [(len(chunks) + 1, 0, 0)]
    if any(not 1 <= a[0] <= b[0] for a, b in zip(runs, runs[1:])):
        raise ValueError("bad stsc")
    offsets: list[int] = []
    for (first, per, _desc), (nxt, _p, _d) in zip(runs, runs[1:]):
        for chunk in range(first, nxt):
            at = chunks[chunk - 1]
            for _ in range(per):
                if len(offsets) == len(sizes):
                    break
                offsets.append(at)
                at += sizes[len(offsets) - 1]
    n = min(len(times), len(offsets), len(sizes))
    return times[:n], offsets[:n], sizes[:n], clock / scale


def span(times: list[float], offsets: list[int], sizes: list[int], t0: float, t1: float) -> tuple[int, int]:
    """Диапазон байтов [lo, hi), покрывающий сэмплы звука окна [t0 − PAD, t1 + PAD]."""
    lo = bisect.bisect_left(times, max(0.0, t0 - PAD))
    hi = max(lo + 1, bisect.bisect_right(times, t1 + PAD))
    return min(offsets[lo:hi]), max(o + z for o, z in zip(offsets[lo:hi], sizes[lo:hi]))


def windows(moov: bytes, data_at: int, head: float = HEAD, tail: float = TAIL) -> Plan:
    """Окна начала и конца файла: время и диапазоны байтов звука; data_at — начало данных mdat."""
    try:
        times, offsets, sizes, duration = audio_samples(moov)
    except (struct.error, IndexError) as exc:
        raise ValueError("broken MP4 tables") from exc
    if not times:
        raise ValueError("empty audio track")
    tail_start = max(0.0, duration - tail)
    head_hi = span(times, offsets, sizes, 0.0, head)[1]
    tail_lo, tail_hi = span(times, offsets, sizes, tail_start, duration)
    ranges = [(lo, hi) for lo, hi in ((data_at, head_hi), (max(tail_lo, head_hi), tail_hi)) if hi > lo]
    return Plan(round(duration, 3), min(head, duration), round(tail_start, 3), ranges)
