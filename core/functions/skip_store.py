"""
Пропуск опенинга, свой поиск по звуку: отпечатки серий и края в базе (aviev_skip_prints, aviev_skip_times).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Группа — тайтл MAL, вид плеера и озвучка (Group): края ищутся по соседним сериям одной группы
(core/functions/skip/). Отпечатки — сырые байты Chromaprint, как их пишет ffmpeg, времена окон — миллисекунды; края
— десятые доли секунды, уже с запасом. Края своего поиска (audio) не переписывают края людей и админа (people, admin —
поправки второго выпуска). Всё синхронно: вызывают в потоке (asyncio.to_thread).
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from typing import Any, NamedTuple

from core.classes.db import connect
from core.functions import player_hosts, source_filters
from core.functions.skip import match
from core.functions.skip.edges import Edges
from core.functions.skip.neighbours import Episode

DUB_MAX = 128  # знаков в имени озвучки группы
KINDS = ("cvh", "kodik")  # виды плеера, у которых свой поиск есть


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
    уже пересчёт по другой длине."""
    op_start: int | None
    op_end: int | None
    ed_start: int | None
    op_from: str | None
    ed_from: str | None
    duration: int
    rechecked: bool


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


def has_prints(group: Group, episode: int) -> bool:
    """Есть ли у серии отпечатки."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"SELECT 1 FROM aviev_skip_prints WHERE {_KEY} AND episode = %s", (*group, episode))
        return cur.fetchone() is not None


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
        cur.execute("SELECT op_start, op_end, ed_start, op_from, ed_from, duration, rechecked FROM aviev_skip_times"
                    f" WHERE {_KEY} AND episode = %s", (*group, episode))
        row = cur.fetchone()
    return Times(*row[:6], bool(row[6])) if row else None


def mark_rechecked(group: Group, episode: int) -> bool:
    """Пересчёт серии по другой длине назначен: отметить; уже был — False."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"UPDATE aviev_skip_times SET rechecked = 1 WHERE {_KEY} AND episode = %s AND rechecked = 0",
                    (*group, episode))
        conn.commit()
        return cur.rowcount > 0


def save_times(group: Group, found: dict[int, tuple[Edges, int, dict[str, Any]]], now: datetime) -> list[int]:
    """Края своего поиска: {номер: (края, длина файла в десятых, детали)}. Край людей или админа остаётся. Ответ —
    номера серий, у которых край зрителю поменялся."""
    if not found:
        return []
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT episode, op_start, op_end, ed_start, op_from, ed_from FROM aviev_skip_times"
                    f" WHERE {_KEY} AND episode BETWEEN %s AND %s", (*group, min(found), max(found)))
        old = {int(row[0]): row[1:] for row in cur.fetchall()}
        changed = []
        for n, (edges, duration, details) in sorted(found.items()):
            row = _merged(old.get(n), edges)
            cur.execute(
                "INSERT INTO aviev_skip_times (mal_id, kind, dub, episode, duration, op_start, op_end, ed_start,"
                " op_from, ed_from, details, updated_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"
                " ON DUPLICATE KEY UPDATE duration = VALUES(duration), op_start = VALUES(op_start),"
                " op_end = VALUES(op_end), ed_start = VALUES(ed_start), op_from = VALUES(op_from),"
                " ed_from = VALUES(ed_from), details = VALUES(details), updated_at = VALUES(updated_at)",
                (*group, n, duration, *row, json.dumps(details, separators=(",", ":"))[:500], now))
            if old.get(n, (None,) * 5) != row:
                changed.append(n)
        conn.commit()
    return changed


def _merged(old: tuple | None, edges: Edges) -> tuple:
    """Строка краёв (op_start, op_end, ed_start, op_from, ed_from): свои — где прежний край тоже свой или его нет."""
    op_start, op_end, ed_start, op_from, ed_from = old or (None, None, None, None, None)
    if op_from in (None, "audio"):
        op_start, op_end = edges.op_start, edges.op_end
        op_from = "audio" if op_start is not None else None
    if ed_from in (None, "audio"):
        ed_start = edges.ed_start
        ed_from = "audio" if ed_start is not None else None
    return op_start, op_end, ed_start, op_from, ed_from
