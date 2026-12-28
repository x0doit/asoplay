"""
Пропуск опенинга: края зрителю — соседи внутри озвучки, образец на тайтл, правило TSAFE и запас.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Порядок для тайтла: neighbours.detect в каждой озвучке → template.refine по всем озвучкам → safe (TSAFE: образец
двигает край только в безопасную сторону — начала не раньше своего края по соседям, конец опенинга не позже). Зрителю
идут только края «точно» (Found.sure), с запасом:
- начало опенинга посреди файла (не раньше MID с) и начало эндинга — PAD_BIG с: песня бывает поверх последнего плана,
  и тогда её начало лежит раньше конца сцены (решения куратора 25.12);
- начало опенинга в начале файла — PAD с, конец опенинга — PAD с раньше.
Окно кнопки опенинга после запаса пустое — опенинга нет; начало эндинга с запасом не раньше конца файла — эндинга нет.
"""
from __future__ import annotations

import dataclasses
import math
from dataclasses import dataclass

from core.functions.skip import neighbours, template
from core.functions.skip.neighbours import Episode, Found

MID = 10.0
PAD = 1.0
PAD_BIG = 5.0


@dataclass(frozen=True)
class Edges:
    """Края зрителю в десятых долях секунды файла: начало и конец опенинга, начало эндинга; нет — None."""
    op_start: int | None
    op_end: int | None
    ed_start: int | None


def safe(own: dict[str, Found | None], new: dict[str, Found | None]) -> dict[str, Found | None]:
    """TSAFE: край по образцу не опаснее своего края по соседям — начала позднее из двух, конец опенинга раннее."""
    out = dict(new)
    for key in ("op", "ed"):
        a, b = own.get(key), new.get(key)
        if a is not None and b is not None:
            out[key] = dataclasses.replace(b, start=max(a.start, b.start),
                                           end=min(a.end, b.end) if key == "op" else b.end)
    return out


def title_found(dubs: dict[object, tuple[dict[int, Episode], int]]) -> dict[tuple[object, int], dict]:
    """Края всех серий тайтла до запаса: {(озвучка, номер): {"op": Found | None, "ed": Found | None}}.
    dubs — {озвучка: (серии с отпечатками, номер первой серии озвучки по списку источника)}."""
    found: dict[tuple[object, int], dict] = {}
    eps: dict[tuple[object, int], Episode] = {}
    for dub, (episodes, first) in dubs.items():
        for n, value in neighbours.detect(episodes, first).items():
            found[(dub, n)], eps[(dub, n)] = value, episodes[n]
    refined = template.refine(eps, found)
    return {key: safe(found[key], refined[key]) for key in found}


def _up(seconds: float) -> int:
    """Секунды → десятые, вверх (начало позже — безопасно)."""
    return math.ceil(round(seconds * 10, 6))


def _down(seconds: float) -> int:
    """Секунды → десятые, вниз (конец опенинга раньше — безопасно)."""
    return math.floor(round(seconds * 10, 6))


def viewer(found: dict[str, Found | None], duration: float) -> Edges:
    """Края зрителю одной серии: только «точно», с запасом; duration — длина файла, с."""
    op, ed = found.get("op"), found.get("ed")
    op_start = op_end = ed_start = None
    if op is not None and op.sure:
        start, end = _up(op.start + (PAD_BIG if op.start >= MID else PAD)), _down(op.end - PAD)
        if start < end:
            op_start, op_end = start, end
    if ed is not None and ed.sure and _up(ed.start + PAD_BIG) < _down(duration):
        ed_start = _up(ed.start + PAD_BIG)
    return Edges(op_start, op_end, ed_start)
