"""
Прокси плеера, часть: своя разметка кнопок Kodik в его документе (жалоба #25).

Автор: Чепела Даниэль Максимович.

Документ плеера Kodik несёт разметку открытым текстом: вызов parseSkipButton("строка", "жанр"), отрезки
«[название]начало-конец» через запятую, время — с, м:сс или ч:мм:сс. find — первый такой вызов (строки в двойных
кавычках, без экранирования); parse — правило самого Kodik (window.parseSkipButton в его скрипте плеера) слово в
слово: годные отрезки 0 ≤ начало < конец, по началу; наложение — конец предыдущего = начало следующего минус 1 с;
название [opening], [ending], [intro] или [credits] — по нему, прочие — как без названия: первый отрезок с началом
не позже 180 с — опенинг, второй из ровно двух с началом не раньше 900 с — эндинг. Отрезок с началом не раньше конца
Kodik не пропускает, а роняет весь разбор — тогда и у нас разметки нет. Для нас опенинг — opening или intro, эндинг —
ending или credits; жанр меняет только надписи Kodik. find(…, skips=True) отдаёт и отрезки без вида: их «Пропустить»
у Kodik в нашем кадре показывает наша кнопка (kodik_own.py); мост кадра Kodik и чужая разметка берут find без них.
"""
from __future__ import annotations

import math
import re
from typing import Any

_CALL = re.compile(r'parseSkipButton\(\s*"([^"\\]*)"\s*,\s*"([^"\\]*)"\s*\)')
_SPAN = re.compile(r"([0-9]+(?::[0-9]+){0,2})-([0-9]+(?::[0-9]+){0,2})")
# Что срезает trim() в JS (пробельные и концы строк) и чего не берёт «.» в его выражении (концы строк)
_JS_SPACE = "\t\n\v\f\r \u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff" + "".join(map(chr, range(0x2000, 0x200B)))
_JS_LINE_END = re.compile("[\n\r\u2028\u2029]")
_KINDS = {"opening": "opening", "intro": "opening", "ending": "ending", "credits": "ending"}
OPENING_BY_START = 180  # без названия: первый отрезок с началом не позже — опенинг
ENDING_BY_START = 900  # без названия: второй из ровно двух с началом не раньше — эндинг


def _seconds(text: str) -> float:
    """«с», «м:сс» или «ч:мм:сс» — секунды, как s() у Kodik: parseInt — число двойной точности, цифр сколько угодно
    (int() на тысячах цифр падает), слишком длинное — бесконечность. Формат уже проверен _SPAN."""
    parts = [float(part) for part in text.split(":")]
    if len(parts) == 3:
        return 3600 * parts[0] + 60 * parts[1] + parts[2]
    return 60 * parts[0] + parts[1] if len(parts) == 2 else parts[0]


def _item(raw: str) -> tuple[str | None, re.Match] | None:
    """Отрезок, как его берёт выражение Kodik ^(?:\\[(.+)\\])?(время-время)$: название — от первой «[» до последней
    «]» (во времени «]» нет), непустое и без концов строк; не подошло — None. Без поиска с возвратом: строка любой
    длины — за один проход."""
    title = None
    if raw.startswith("["):
        close = raw.rfind("]")
        if close < 2 or _JS_LINE_END.search(raw, 1, close):
            return None
        title, raw = raw[1:close], raw[close + 1:]
    span = _SPAN.fullmatch(raw)
    return (title, span) if span else None


def parse(markup: str) -> list[dict[str, Any]] | None:
    """Отрезки разметки, как их видит Kodik: [{start, end, kind}] по началу, kind — opening, ending или None
    («Пропустить»); годных нет или разбор упал бы у Kodik — None."""
    items = []
    for raw in markup.split(","):
        found = _item(raw.strip(_JS_SPACE))
        if not found:
            continue
        title, span = found
        start, end = _seconds(span.group(1)), _seconds(span.group(2))
        if not 0 <= start < end:
            return None  # у Kodik такой отрезок роняет весь разбор: кнопок нет никаких
        items.append({"start": start, "end": end, "title": title})
    items.sort(key=lambda item: item["start"])
    n = 0
    while n < len(items) - 1:
        if items[n]["end"] >= items[n + 1]["start"]:
            items[n]["end"] = items[n + 1]["start"] - 1
        else:
            n += 1
    for i, item in enumerate(items):
        title = item.pop("title")
        if title in _KINDS:
            item["kind"] = _KINDS[title]
        elif item["start"] <= OPENING_BY_START and i == 0:
            item["kind"] = "opening"
        elif item["start"] >= ENDING_BY_START and i == 1 and len(items) == 2:
            item["kind"] = "ending"
        else:
            item["kind"] = None
    return items or None


def find(text: str, skips: bool = False) -> dict[str, Any] | None:
    """Своя разметка документа Kodik: {own: True, opening: [н, к] | None, ending: [н, к] | None}, секунды целыми —
    опенинг первый из размеченных, эндинг последний; отрезок, у которого после наложения конец не дальше начала или
    бесконечен, — None. С skips — ещё skips: все отрезки без вида, [[н, к], …] по началу, только годные. Вызова нет
    или он не разобрался (пустая строка, мусор) — None."""
    match = _CALL.search(text)
    items = parse(match.group(1)) if match else None
    if not items:
        return None

    def span(item: dict[str, Any] | None) -> list[int] | None:
        """Отрезок — [н, к] целыми, если н < к < ∞; иначе None."""
        if not item or not item["start"] < item["end"] < math.inf:
            return None
        return [int(item["start"]), int(item["end"])]

    def pick(kind: str, order: list) -> list[int] | None:
        """Первый отрезок вида kind в порядке order (span)."""
        return span(next((item for item in order if item["kind"] == kind), None))

    marks = {"own": True, "opening": pick("opening", items), "ending": pick("ending", items[::-1])}
    if skips:
        marks["skips"] = [found for found in (span(item) for item in items if item["kind"] is None) if found]
    return marks
