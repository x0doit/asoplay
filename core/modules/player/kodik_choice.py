"""
Прокси плеера, часть: выбор чужой разметки Kodik (жалоба #25 (ii)) — без запросов, по записям озвучек.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Записи — другие озвучки Kodik той же серии (kodik_foreign.py): {opening, ending, duration} — отрезки [начало, конец]
в секундах или None и длина серии у озвучки; «none» — разметки нет; «unknown» — не узнали. d — длина серии у кадра
страницы.
- Признак копии: у двух записей с разметкой опенинг один (начало и конец ±1 с), а длины расходятся больше чем на 2 с —
  чужого опенинга нет: при сомнении нашей кнопки нет. У эндинга такого признака нет.
- Годные — с опенингом и длиной ±1 с от d; выбранная — ближайшая по длине. Её опенинг сверяется с каждой другой
  годной: начало с началом, конец с концом; больше 2 с где угодно — опенинга нет. Одна годная — её опенинг.
- Эндинг — у выбранной, если начала эндингов годных сходятся до 2 с; иначе (и если у выбранной его нет) — самое
  позднее начало из годных с его концом: окно «Следующей серии» не раньше настоящего эндинга.
- Отрезок годен, только если 0 ≤ начало < конец ≤ d.
- state: ok — годные есть; unknown — годных нет, но есть «unknown»; none — все известны, годных нет.
"""
from __future__ import annotations

from typing import Any

NEAR = 1.0    # длина годной — ±1 с от d; опенинги копии — ±1 с
SPREAD = 2.0  # расхождение опенингов годных, начал их эндингов и длин копии


def choose(d: float, records: list[Any]) -> dict[str, Any]:
    """Ответ странице по записям при длине серии d: {state, opening, ending}, отрезки — [начало, конец] или None."""
    marked = [record for record in records if isinstance(record, dict)]
    good = sorted((record for record in marked if record["opening"] and abs(record["duration"] - d) <= NEAR),
                  key=lambda record: abs(record["duration"] - d))
    if not good:
        return {"state": "unknown" if "unknown" in records else "none", "opening": None, "ending": None}
    best = good[0]
    opening = best["opening"]
    if _copied(marked) or any(_apart(opening, other["opening"]) for other in good[1:]):
        opening = None
    endings = [record for record in good if record["ending"]]
    starts = [record["ending"][0] for record in endings]
    if best["ending"] and max(starts) - min(starts) <= SPREAD:
        ending = best["ending"]
    else:
        ending = max(endings, key=lambda record: record["ending"][0])["ending"] if endings else None
    return {"state": "ok", "opening": _fits(opening, d), "ending": _fits(ending, d)}


def _apart(one: list, other: list) -> bool:
    """Отрезки расходятся: начало с началом или конец с концом — больше SPREAD."""
    return abs(one[0] - other[0]) > SPREAD or abs(one[1] - other[1]) > SPREAD


def _copied(marked: list[dict]) -> bool:
    """Признак копии: у двух записей опенинг один (начало и конец ±NEAR), а длины расходятся больше SPREAD."""
    found = [record for record in marked if record["opening"]]
    return any(abs(one["opening"][0] - other["opening"][0]) <= NEAR
               and abs(one["opening"][1] - other["opening"][1]) <= NEAR
               and abs(one["duration"] - other["duration"]) > SPREAD
               for index, one in enumerate(found) for other in found[index + 1:])


def _fits(span: list | None, d: float) -> list | None:
    """Отрезок, если 0 ≤ начало < конец ≤ d; иначе None."""
    return [span[0], span[1]] if span and 0 <= span[0] < span[1] <= d else None
