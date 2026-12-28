"""
Пропуск опенинга: опенинг и эндинг серии — по соседним сериям той же озвучки.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Озвучка — тайтл, вид плеера и озвучка (файлы одной сборки). Начало серии N сравнивается с началами N−1, N+1, N−2,
N+2 (опенинг), конец — с концами тех же соседей (эндинг); конец первой серии озвучки — ещё и с началом второй: песня
опенинга часто звучит в первой серии вместо эндинга. Кандидаты сводятся: начала и концы в пределах ±AGREE с — одно
время (медиана). «Точно» — сошлись два соседа и больше, и кусок не упёрся в дальний край своего окна (там он
обрезан). Время — секунды файла серии: у конца — от начала его окна (Episode.tail_start). Край конца ряда — плюс
END_PAD с: точка отпечатка описывает окно звука около 2 с, и последняя совпавшая точка стоит раньше конца песни.
"""
from __future__ import annotations

import array
import statistics
from dataclasses import dataclass

from core.functions.skip import match

HEAD = 720.0  # окно начала — первые HEAD с файла
TAIL = 300.0  # окно конца — последние TAIL с файла
AGREE = 2.0
START_PAD = 0.0
END_PAD = 1.5
NEIGHBOURS = (-1, 1, -2, 2)
EDGE = 2.5  # кусок, упёршийся в дальний край окна (конец окна начала, начало окна конца), обрезан


@dataclass(frozen=True)
class Episode:
    """Отпечатки серии: head — окно начала (с 0 с файла, head_s с), tail — окно конца (с tail_start с) или None;
    duration — длина файла, с."""
    head: array.array
    tail: array.array | None
    head_s: float
    tail_start: float
    duration: float


@dataclass(frozen=True)
class Found:
    """Найденный кусок: начало и конец (с файла серии), сколько соседей дали это время, обрезан ли он краем окна."""
    start: float
    end: float
    votes: int
    clipped: bool = False

    @property
    def sure(self) -> bool:
        """«Точно»: сошлись два соседа и больше, кусок не обрезан."""
        return self.votes >= 2 and not self.clipped


def _candidate(a: array.array, b: array.array, base: float) -> tuple[float, float] | None:
    """Общий кусок a и b → (начало, конец) во времени серии a; base — начало окна a в файле."""
    found = match.common(a, b)
    if found is None:
        return None
    return base + found.start * match.STEP + START_PAD, base + found.end * match.STEP + END_PAD


def pick(candidates: list[tuple[float, float] | None]) -> Found | None:
    """Самая большая группа согласных кандидатов (оба края в ±AGREE с) → медианы её краёв."""
    found = [c for c in candidates if c]
    best: list[tuple[float, float]] = []
    for s, e in found:
        near = [(s2, e2) for s2, e2 in found if abs(s2 - s) <= AGREE and abs(e2 - e) <= AGREE]
        if len(near) > len(best):
            best = near
    if not best:
        return None
    return Found(statistics.median(s for s, _ in best), statistics.median(e for _, e in best), len(best))


def detect(episodes: dict[int, Episode], first: int) -> dict[int, dict[str, Found | None]]:
    """Опенинг и эндинг каждой серии одной озвучки: {номер: {"op": …, "ed": …}}. first — номер первой серии озвучки
    по списку источника (не по скачанным): только её конец сравнивается ещё и с началом следующей."""
    out: dict[int, dict[str, Found | None]] = {}
    for n, ep in episodes.items():
        others = [episodes[n + d] for d in NEIGHBOURS if n + d in episodes]
        op = pick([_candidate(ep.head, o.head, 0.0) for o in others])
        if op and op.end >= ep.head_s - EDGE + END_PAD:
            op = Found(op.start, op.end, op.votes, clipped=True)
        ed = None
        if ep.tail is not None:
            cands = [_candidate(ep.tail, o.tail, ep.tail_start) for o in others if o.tail is not None]
            if n == first and n + 1 in episodes:
                cands.append(_candidate(ep.tail, episodes[n + 1].head, ep.tail_start))
            ed = pick(cands)
            if ed and ed.start <= ep.tail_start + EDGE + START_PAD:
                ed = Found(ed.start, ed.end, ed.votes, clipped=True)
        out[n] = {"op": op, "ed": ed}
    return out
