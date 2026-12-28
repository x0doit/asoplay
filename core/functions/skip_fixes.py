"""
Пропуск опенинга: поправки зрителей («Неточно?») — свои, общие и сигнал для разбора.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Поправка — край серии группы (op_start, op_end, ed_start) от вошедшего зрителя, десятые доли секунды файла той длины,
что у строки краёв aviev_skip_times. Строки нет — поправка заводит её с длиной файла зрителя, без краёв (свой поиск ещё
не смотрел серию: /src/skip ставит её в очередь, как без строки). Последняя поправка человека на край заменяет прежнюю
(aviev_skip_fixes); своя видна ему сразу (own). Для всех — когда двое разных зрителей сошлись на крае: самая большая
группа поправок в пределах AGREE, их среднее идёт в строку краёв с origin people; у опенинга origin один на пару
(op_from), край пары без согласия остаётся прежним, а сама пара меняется только целой: не длиннее LONGEST и с концом в
первой половине серии; край админа (admin) люди не меняют. Свой поиск края людей не переписывает, пока длина файла
та же, а при другой снимает и их, и поправки серии (core/functions/skip_store.py). Поправка края своего поиска больше
чем на CUT в сторону, где мы срезали бы серию (начало — позже, конец опенинга — раньше), — строка в журнал и счёт в
панели (skip_traffic.status, cut). Всё синхронно: вызывают в потоке (asyncio.to_thread).
"""
from __future__ import annotations

import logging
from datetime import datetime

from core.classes.db import connect
from core.functions import skip_traffic
from core.functions.skip import match
from core.functions.skip_store import SAME, Group

log = logging.getLogger("asoplay.skip")

EDGES = ("op_start", "op_end", "ed_start")
AGREE = 30  # десятых: двое сошлись, если их поправки не дальше 3 с
CUT = 10    # десятых: поправка дальше 1 с в сторону среза — сигнал для разбора
LONGEST = round(match.MAX_LEN * 10)  # десятых: общий опенинг людей не длиннее того, что ищет свой поиск

_KEY = "mal_id = %s AND kind = %s AND dub = %s AND episode = %s"


class OtherFile(Exception):
    """У зрителя другой файл серии, чем у строки краёв: поправка не принимается."""


def own(user_id: int, group: Group, episode: int) -> dict[str, int]:
    """Свои поправки зрителя на серию: край → десятые."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"SELECT edge, value FROM aviev_skip_fixes WHERE user_id = %s AND {_KEY}",
                    (user_id, *group, episode))
        return {str(edge): int(value) for edge, value in cur.fetchall() if edge in EDGES}


def agreed(values: list[int]) -> int | None:
    """Общий край по поправкам разных зрителей: самая большая группа значений в пределах AGREE (при равенстве — более
    тесная, потом более ранняя), если в ней не меньше двух, — их среднее; иначе None."""
    ordered = sorted(values)
    best: list[int] = []
    for i, low in enumerate(ordered):
        near = [v for v in ordered[i:] if v - low <= AGREE]
        if len(near) > len(best) or (len(near) == len(best) and near[-1] - near[0] < best[-1] - best[0]):
            best = near
    return round(sum(best) / len(best)) if len(best) >= 2 else None


def save(user_id: int, group: Group, episode: int, duration: int, values: dict[str, int], now: datetime) -> bool:
    """Поправки зрителя на серию (край → десятые, файл длиной duration) — в базу, общие края по согласию — в строку
    краёв. У строки другой файл (длина дальше SAME) — OtherFile, ничего не записано. Ответ — сменились ли края для всех
    (тогда вкладкам серии — кадр skips)."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("INSERT IGNORE INTO aviev_skip_times (mal_id, kind, dub, episode, duration, updated_at)"
                    " VALUES (%s, %s, %s, %s, %s, %s)", (*group, episode, duration, now))
        cur.execute("SELECT duration, op_start, op_end, ed_start, op_from, ed_from FROM aviev_skip_times"
                    f" WHERE {_KEY} FOR UPDATE", (*group, episode))
        row = cur.fetchone()
        if abs(int(row[0]) - duration) > SAME:
            raise OtherFile()
        for edge, value in values.items():
            cur.execute("INSERT INTO aviev_skip_fixes (user_id, mal_id, kind, dub, episode, edge, value, created_at)"
                        " VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON DUPLICATE KEY UPDATE value = VALUES(value),"
                        " created_at = VALUES(created_at)", (user_id, *group, episode, edge, value, now))
        cur.execute(f"SELECT edge, value FROM aviev_skip_fixes WHERE {_KEY}", (*group, episode))
        votes: dict[str, list[int]] = {}
        for edge, value in cur.fetchall():
            votes.setdefault(str(edge), []).append(int(value))
        old = tuple(row[1:])
        new = _people(old, {edge: agreed(votes.get(edge, [])) for edge in values}, int(row[0]))
        if new != old:
            cur.execute("UPDATE aviev_skip_times SET op_start = %s, op_end = %s, ed_start = %s, op_from = %s,"
                        f" ed_from = %s, updated_at = %s WHERE {_KEY}", (*new, now, *group, episode))
        conn.commit()
    _signal(group, episode, old, values)
    return new != old


def _people(old: tuple, shared: dict[str, int | None], duration: int) -> tuple:
    """Строка краёв (op_start, op_end, ed_start, op_from, ed_from) с общими краями shared: край, по которому сошлись, —
    их среднее, origin people; у опенинга — на пару, край пары без согласия прежний; край админа — как был. Опенинг —
    только целой парой: оба края есть, 0 < конец − начало ≤ LONGEST, конец не дальше половины серии (duration — длина
    строки, десятые; зеркало правила эндинга). Иначе пара прежняя: двое не сделают «Пропустить» на всю серию."""
    op_start, op_end, ed_start, op_from, ed_from = old
    start, end = shared.get("op_start"), shared.get("op_end")
    if (start is not None or end is not None) and op_from != "admin":
        start = op_start if start is None else start
        end = op_end if end is None else end
        if start is not None and end is not None and 0 < end - start <= LONGEST and end * 2 <= duration:
            op_start, op_end, op_from = start, end, "people"
    if shared.get("ed_start") is not None and ed_from != "admin":
        ed_start, ed_from = shared["ed_start"], "people"
    return op_start, op_end, ed_start, op_from, ed_from


def _signal(group: Group, episode: int, old: tuple, values: dict[str, int]) -> None:
    """Поправка края своего поиска (audio) дальше CUT в сторону среза — строка в журнал и счёт в панели."""
    op_start, op_end, ed_start, op_from, ed_from = old
    ours = {"op_start": op_start if op_from == "audio" else None, "op_end": op_end if op_from == "audio" else None,
            "ed_start": ed_start if ed_from == "audio" else None}
    for edge, value in values.items():
        if ours[edge] is None:
            continue
        cut = ours[edge] - value if edge == "op_end" else value - ours[edge]
        if cut > CUT:
            skip_traffic.status["cut"] += 1
            log.info("skip: anime %s episode %s (%s) %s fixed %.1f s to the cut side",
                     group.mal_id, episode, group.kind, edge, cut / 10)
