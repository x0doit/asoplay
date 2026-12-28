"""
Пропуск опенинга: уточнение краёв опенинга и эндинга по образцу песни — один образец на тайтл, все его озвучки.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Песня одна во всех сериях, где она есть, а её края в отдельной серии бывают закрыты: реплики холодного открытия
поверх первых нот, последняя сцена поверх начала эндинга, голос поверх заставки. Поэтому образец собирается из всех
озвучек тайтла (ключ серии — (озвучка, номер)):
1. берётся самый длинный общий кусок среди пар соседних серий одной озвучки;
2. он ставится на своё место в каждой серии тайтла: место ищется голосованием, по открытой части;
3. образец обрезается до сплошного куска с наибольшей суммой (доля серий, где точка «на месте», минус TRIM): так
   отпадает звук, общий только паре, из которой взят образец, и одиночные случайные совпадения у его краёв;
4. в каждой серии, где обрезанный образец стоит на месте в доле MIN_FIT точек, края берутся у образца.

Песен бывает две и больше (новый опенинг со второй половины), поэтому образцы подбираются по очереди, пока серии с
найденным куском не кончатся. Уверенность — только от соседей (neighbours): образец сам по себе «точно» не даёт, а
не согласный с соседями край (ни начало, ни конец не ближе AGREE) её снимает. Двигать край зрителю образец может
только в безопасную сторону — это делает edges.safe (правило TSAFE).
"""
from __future__ import annotations

import array

from core.functions.skip import match
from core.functions.skip.neighbours import AGREE, EDGE, END_PAD, START_PAD, Episode, Found

FIT = 10  # точка образца «на месте», если отличается не больше чем на FIT бит (песня под репликами — 9–13)
TRIM = 0.3  # край образца держится, если точка на месте хотя бы в такой доле серий
MIN_FIT = 0.6  # доля точек обрезанного образца на месте, чтобы край серии брался у образца
CANDIDATES = 6  # из скольких самых длинных пар выбирается образец

Key = tuple[object, int]  # (озвучка, номер серии)


def _place(t: array.array, x: array.array) -> tuple[int, list[bool]] | None:
    """Место образца t в ряду x: (сдвиг, «на месте» по каждой точке t; вне ряда x — False) или None."""
    best = None
    for shift, _votes in match.shifts(t, x):
        marks = [0 <= j + shift < len(x) and (t[j] ^ x[j + shift]).bit_count() <= FIT for j in range(len(t))]
        if best is None or sum(marks) > sum(best[1]):
            best = (shift, marks)
    return best


def _core(share: list[float]) -> tuple[int, int]:
    """Сплошной кусок с наибольшей суммой (доля − TRIM): (первая точка, последняя точка); пустой — (0, −1)."""
    best, best_lo, best_hi, acc, lo = 0.0, 0, -1, 0.0, 0
    for j, value in enumerate(share):
        if acc <= 0:
            acc, lo = 0.0, j
        acc += value - TRIM
        if acc > best:
            best, best_lo, best_hi = acc, lo, j
    return best_lo, best_hi


def _part(ep: Episode, part: int) -> array.array | None:
    """Окно серии: 0 — начало, 1 — конец."""
    return ep.head if part == 0 else ep.tail


def _pairs(eps: dict[Key, Episode], part: int) -> list[tuple[Key, match.Common]]:
    """Общие куски соседних пар (N и N+1, N и N+2) одной озвучки в одной части окна, самые длинные первыми."""
    out, edge = [], round(EDGE / match.STEP)
    for n in eps:
        for m in ((n[0], n[1] + 1), (n[0], n[1] + 2)):
            a, b = _part(eps[n], part), _part(eps[m], part) if m in eps else None
            if a is None or b is None or (c := match.common(a, b)) is None:
                continue
            # кусок, упёршийся в дальний край окна хотя бы одной серии, обрезан — образцом не годится
            cut = (c.end >= len(a) - edge or c.end + c.shift >= len(b) - edge if part == 0
                   else c.start <= edge or c.start + c.shift <= edge)
            if not cut:
                out.append((n, c))
    return sorted(out, key=lambda p: p[1].end - p[1].start, reverse=True)


def _try(eps: dict[Key, Episode], part: int, todo: set[Key], n: Key, c: match.Common):
    """Образец из пары n на сериях todo: (оценка — сумма ядра, ядро lo..hi, места) или None."""
    t = _part(eps[n], part)[c.start:c.end + 1]
    placed = {e: p for e in todo if (p := _place(t, _part(eps[e], part))) is not None}
    share = [sum(p[1][j] for p in placed.values()) / max(1, len(placed)) for j in range(len(t))]
    lo, hi = _core(share)
    if (hi - lo) * match.STEP < match.MIN_LEN:
        return None
    return sum(share[lo:hi + 1]) - TRIM * (hi - lo + 1), lo, hi, placed


def _edges(eps: dict[Key, Episode], part: int, e: Key, shift: int, lo: int, hi: int, old: Found) -> Found:
    """Края образца в серии e. Начало файла (у окна начала) и конец файла (у окна конца) — настоящие края; дальний
    край окна — обрезка: кусок, дошедший до него ближе EDGE, «точно» не бывает."""
    size, first, last = len(_part(eps[e], part)), shift + lo, shift + hi
    base = 0.0 if part == 0 else eps[e].tail_start
    start = base + max(first, 0 if part == 0 else first) * match.STEP + START_PAD
    end = base + min(last, size - 1 if part == 1 else last) * match.STEP + END_PAD
    edge = round(EDGE / match.STEP)
    cut = last >= size - edge if part == 0 else first <= edge
    agree = abs(start - old.start) <= AGREE or abs(end - old.end) <= AGREE
    return Found(start, end, old.votes if agree else 1, old.clipped or cut)


def refine(eps: dict[Key, Episode], found: dict[Key, dict]) -> dict[Key, dict]:
    """Края опенинга и эндинга по образцам; серии без образца остаются как нашли соседи. Из CANDIDATES самых
    длинных пар берётся образец с наибольшей поддержкой: у пары с репликами поверх края песни этот край короче."""
    out = {n: dict(v) for n, v in found.items()}
    for key, part in (("op", 0), ("ed", 1)):
        todo = {n for n in found if found[n][key] is not None and _part(eps[n], part) is not None}
        pairs = _pairs(eps, part)
        while todo and pairs:
            cands = [p for p in pairs if p[0] in todo][:CANDIDATES] or pairs[:1]
            tried = [(r, p) for p in cands if (r := _try(eps, part, todo, *p)) is not None]
            pairs = [p for p in pairs if p not in cands] if not tried else pairs
            if not tried:
                continue
            (_score, lo, hi, placed), chosen = max(tried, key=lambda x: x[0][0])
            pairs.remove(chosen)
            fits = {e for e, (_s, marks) in placed.items() if sum(marks[lo:hi + 1]) >= MIN_FIT * (hi - lo + 1)}
            for e in fits:
                out[e][key] = _edges(eps, part, e, placed[e][0], lo, hi, found[e][key])
                todo.discard(e)
    return out
