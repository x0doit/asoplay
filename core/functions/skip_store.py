"""
Пропуск опенинга, свой поиск по звуку: отпечатки серий и края в базе (aviev_skip_prints, aviev_skip_times).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Группа — тайтл MAL, вид плеера и озвучка (Group): края ищутся по соседним сериям одной группы
(core/functions/skip/). Отпечатки — сырые байты Chromaprint, как их пишет ffmpeg, времена окон — миллисекунды; края
— десятые доли секунды, уже с запасом. Края своего поиска (audio) не переписывают края людей (people — сошлись двое
зрителей, core/functions/skip_fixes.py) и админа (admin). Но длина файла у строки другая (дальше SAME) — края людей и
админа и поправки серии снимаются: они к прежнему файлу; снятый край админа — в журнал службы и в журнал действий
(core/functions/skip_dropped.py). Всё синхронно: вызывают в потоке (asyncio.to_thread).
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from typing import Any, NamedTuple

from core.classes.db import connect
from core.functions import player_hosts, skip_dropped, source_filters
from core.functions.skip import match
from core.functions.skip.edges import Edges
from core.functions.skip.neighbours import Episode

DUB_MAX = 128  # знаков в имени озвучки группы
KINDS = ("cvh", "kodik")  # виды плеера, у которых свой поиск есть
SAME = 10  # десятых: длина файла зрителя и строки краёв — тот же файл


class Group(NamedTuple):
    """Группа серий: тайтл MAL, вид плеера (KINDS) и озвучка (имя после source_filters.norm_dub_name)."""
    mal_id: int
    kind: str
    dub: str


@dataclass(frozen=True)
class Prints:
    """Отпечатки серии: head — окно начала (head_ms), tail — окно конца с tail_ms (None — окна конца нет);
    duration_ms — длина файла."""
    duration_ms: int
    head: bytes
    head_ms: int
    tail: bytes | None
    tail_ms: int | None


class Times(NamedTuple):
    """Края серии зрителю, десятые: опенинг (op_start, op_end), начало эндинга; откуда они; длина файла; назначен ли
    уже пересчёт по другой длине; смотрел ли серию свой поиск (строку без него заводит поправка зрителя)."""
    op_start: int | None
    op_end: int | None
    ed_start: int | None
    op_from: str | None
    ed_from: str | None
    duration: int
    rechecked: bool
    searched: bool = True


class Saved(NamedTuple):
    """Итог записи своего поиска: changed — серии, у которых край зрителю поменялся или сняты поправки; dropped — из
    них те, где снят край админа (другая длина файла)."""
    changed: list[int]
    dropped: list[int]


_KEY = "mal_id = %s AND kind = %s AND dub = %s"


def group_of(mal_id: int, url: str, name: Any) -> Group | None:
    """Группа записи: тайтл, вид плеера по адресу кадра (только KINDS) и озвучка, как её сравнивает страница
    (source_filters.norm_dub_name, не длиннее DUB_MAX). Вид не из KINDS или имени нет — None."""
    kind = player_hosts.player_kind(url)
    dub = source_filters.norm_dub_name(str(name or ""))[:DUB_MAX]
    return Group(mal_id, kind, dub) if kind in KINDS and dub else None


def save_prints(group: Group, episode: int, prints: Prints, now: datetime) -> None:
    """Записать отпечатки серии (новые заменяют прежние: длина файла могла смениться)."""
    with connect() as conn:
        conn.cursor().execute(
            "INSERT INTO aviev_skip_prints (mal_id, kind, dub, episode, duration_ms, head_ms, tail_ms, head, tail,"
            " created_at, used_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON DUPLICATE KEY UPDATE"
            " duration_ms = VALUES(duration_ms), head_ms = VALUES(head_ms), tail_ms = VALUES(tail_ms),"
            " head = VALUES(head), tail = VALUES(tail), created_at = VALUES(created_at), used_at = VALUES(used_at)",
            (*group, episode, prints.duration_ms, prints.head_ms, prints.tail_ms, prints.head, prints.tail, now, now))
        conn.commit()


def printed(group: Group, episodes: list[int]) -> set[int]:
    """Какие из серий episodes группы уже с отпечатками."""
    if not episodes:
        return set()
    marks = ", ".join(["%s"] * len(episodes))
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"SELECT episode FROM aviev_skip_prints WHERE {_KEY} AND episode IN ({marks})", (*group, *episodes))
        return {int(row[0]) for row in cur.fetchall()}


def prints_near(mal_id: int, low: int, high: int, now: datetime) -> dict[tuple[str, str], dict[int, Episode]]:
    """Отпечатки серий low…high всех групп тайтла: {(вид, озвучка): {номер: Episode}}; used_at — now."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT kind, dub, episode, duration_ms, head_ms, tail_ms, head, tail FROM aviev_skip_prints"
                    " WHERE mal_id = %s AND episode BETWEEN %s AND %s", (mal_id, low, high))
        rows = cur.fetchall()
        cur.execute("UPDATE aviev_skip_prints SET used_at = %s WHERE mal_id = %s AND episode BETWEEN %s AND %s",
                    (now, mal_id, low, high))
        conn.commit()
    out: dict[tuple[str, str], dict[int, Episode]] = {}
    for kind, dub, n, duration, head_ms, tail_ms, head, tail in rows:
        has_tail = tail is not None and tail_ms is not None
        out.setdefault((kind, dub), {})[int(n)] = Episode(
            match.from_raw(bytes(head)), match.from_raw(bytes(tail)) if has_tail else None, head_ms / 1000,
            tail_ms / 1000 if has_tail else 0.0, duration / 1000)
    return out


def times(group: Group, episode: int) -> Times | None:
    """Края серии; нет строки — None."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT op_start, op_end, ed_start, op_from, ed_from, duration, rechecked, details IS NOT NULL"
                    f" FROM aviev_skip_times WHERE {_KEY} AND episode = %s", (*group, episode))
        row = cur.fetchone()
    return Times(*row[:6], bool(row[6]), bool(row[7])) if row else None


def mark_rechecked(group: Group, episode: int) -> bool:
    """Пересчёт серии по другой длине назначен: отметить; уже был — False."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"UPDATE aviev_skip_times SET rechecked = 1 WHERE {_KEY} AND episode = %s AND rechecked = 0",
                    (*group, episode))
        conn.commit()
        return cur.rowcount > 0


def save_times(group: Group, found: dict[int, tuple[Edges, int, dict[str, Any]]], now: datetime) -> Saved:
    """Края своего поиска: {номер: (края, длина файла в десятых, детали)}. Край людей или админа остаётся; у строки
    другая длина файла (дальше SAME) — края людей и админа и поправки серии (aviev_skip_fixes) снимаются в той же
    транзакции, снятый край админа — в журналы (skip_dropped). Строки краёв читаются FOR UPDATE: запись админа между
    чтением и записью ждёт конца транзакции, а не затирается прежним краем."""
    if not found:
        return Saved([], [])
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT episode, duration, op_start, op_end, ed_start, op_from, ed_from FROM aviev_skip_times"
                    f" WHERE {_KEY} AND episode BETWEEN %s AND %s FOR UPDATE", (*group, min(found), max(found)))
        old = {int(row[0]): (int(row[1]), row[2:]) for row in cur.fetchall()}
        changed, dropped = [], []
        for n, (edges, duration, details) in sorted(found.items()):
            length, before = old.get(n, (duration, None))
            moved = abs(length - duration) > SAME
            if moved:
                cur.execute(f"DELETE FROM aviev_skip_fixes WHERE {_KEY} AND episode = %s", (*group, n))
            row = _merged(before, edges, moved)
            cur.execute(
                "INSERT INTO aviev_skip_times (mal_id, kind, dub, episode, duration, op_start, op_end, ed_start,"
                " op_from, ed_from, details, updated_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"
                " ON DUPLICATE KEY UPDATE duration = VALUES(duration), op_start = VALUES(op_start),"
                " op_end = VALUES(op_end), ed_start = VALUES(ed_start), op_from = VALUES(op_from),"
                " ed_from = VALUES(ed_from), details = VALUES(details), updated_at = VALUES(updated_at)",
                (*group, n, duration, *row, json.dumps(details, separators=(",", ":"))[:500], now))
            if moved and before is not None and skip_dropped.dropped(cur, group, n, tuple(before), length, duration):
                dropped.append(n)
            if moved or (before or (None,) * 5) != row:
                changed.append(n)
        conn.commit()
    return Saved(changed, dropped)


def _merged(old: tuple | None, edges: Edges, moved: bool) -> tuple:
    """Строка краёв (op_start, op_end, ed_start, op_from, ed_from): свои — где прежний край тоже свой или его нет, а
    при другой длине файла (moved) — и на месте края людей и админа: они к прежнему файлу. Иначе край админа
    остаётся."""
    ours = (None, "audio", "people", "admin") if moved else (None, "audio")
    op_start, op_end, ed_start, op_from, ed_from = old or (None, None, None, None, None)
    if op_from in ours:
        op_start, op_end = edges.op_start, edges.op_end
        op_from = "audio" if op_start is not None else None
    if ed_from in ours:
        ed_start = edges.ed_start
        ed_from = "audio" if ed_start is not None else None
    return op_start, op_end, ed_start, op_from, ed_from
