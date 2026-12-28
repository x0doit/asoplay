"""
Пропуск опенинга: список HLS серии — куски, покрывающие окна начала и конца.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Без сети: текст списка (media playlist) приходит от обвязки, адреса кусков возвращаются ей. Окно начала — куски,
которые начинаются раньше HEAD с, окно конца — куски, которые заканчиваются позже (длина − TAIL) с и не вошли в
начало. Куски подряд склеиваются обвязкой в один файл на окно; ffmpeg читает его с диска. Список чужой, поэтому
не берём его с ключом шифрования, с кусками внутри одного файла (BYTERANGE) и с отдельным началом потока (MAP);
длина куска — конечная и больше нуля, кусков — не больше MAX_SEGMENTS.
"""
from __future__ import annotations

import math
import urllib.parse
from dataclasses import dataclass
from typing import NamedTuple

from core.functions.skip.neighbours import HEAD, TAIL

MAX_SEGMENTS = 20_000  # кусков: по 2 с — 11 ч; больше — список испорчен


class Segment(NamedTuple):
    """Кусок списка: адрес, начало и длина, с."""
    url: str
    start: float
    length: float


@dataclass(frozen=True)
class Windows:
    """Куски окон и их время: head_s — длина окна начала, tail_start — начало окна конца (None — конца нет)."""
    duration: float
    head: list[Segment]
    tail: list[Segment]
    head_s: float
    tail_start: float | None


def segments(text: str, url: str) -> list[Segment]:
    """Куски списка по порядку; адреса — относительно адреса самого списка. Шифрование, BYTERANGE, MAP, неверная
    длина куска, больше MAX_SEGMENTS кусков или пустой список — ValueError (без адресов в тексте)."""
    out: list[Segment] = []
    start, length = 0.0, None
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("#EXT-X-KEY") and "METHOD=NONE" not in line:
            raise ValueError("encrypted HLS")
        if line.startswith(("#EXT-X-BYTERANGE", "#EXT-X-MAP")):
            raise ValueError("unsupported HLS: " + line[1:].split(":")[0])
        if line.startswith("#EXTINF:"):
            length = _length(line[8:].split(",")[0])
        elif line and not line.startswith("#") and length is not None:
            if len(out) == MAX_SEGMENTS:
                raise ValueError("too many HLS segments")
            out.append(Segment(urllib.parse.urljoin(url, line), start, length))
            start += length
            length = None
    if not out:
        raise ValueError("empty HLS")
    return out


def _length(text: str) -> float:
    """Длина куска из #EXTINF: конечное число больше нуля, иначе ValueError (без самого текста: в нём бывает адрес)."""
    try:
        value = float(text)
    except ValueError:
        raise ValueError("bad EXTINF") from None
    if not (math.isfinite(value) and value > 0):
        raise ValueError("bad EXTINF")
    return value


def windows(segs: list[Segment], head: float = HEAD, tail: float = TAIL) -> Windows:
    """Куски окон начала и конца. Окно начала — всегда начало списка (длины кусков больше нуля), поэтому окно конца
    берётся после него, без поиска по окну начала."""
    total = segs[-1].start + segs[-1].length
    first = [s for s in segs if s.start < head]
    last = [s for s in segs[len(first):] if s.start + s.length > total - tail]
    return Windows(round(total, 3), first, last, round(sum(s.length for s in first), 3),
                   round(last[0].start, 3) if last else None)
