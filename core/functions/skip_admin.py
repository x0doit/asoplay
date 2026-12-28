"""
Пропуск опенинга: края администратора из панели — группы тайтла, страница серий группы и запись краёв серии.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Край админа (admin) в aviev_skip_times главнее всех на странице: свой поиск его не переписывает, зрители не меняют, а
при другой длине файла его снимает пересчёт (core/functions/skip_dropped.py). Записать можно только серию, которую
свой поиск или поправка зрителя уже завели, и только для того же файла (±SAME): строка читается FOR UPDATE и пишется
одной транзакцией с журналом действий (skip.edges, core/functions/admin_audit.py). Снятый край возвращается к тому,
что было бы без админа: свой поиск — по details строки (края до запаса, тот же запас — edges.viewer; с точностью до
десятой), поверх — согласие зрителей по их поправкам (core/functions/skip_fixes.py). Времена в базе — десятые, наружу —
секунды с одной цифрой. Маршруты — core/admin/skip.py. Всё синхронно: вызывают в потоке (asyncio.to_thread).
"""
from __future__ import annotations

import json
from datetime import datetime
from typing import Any

from core.classes.db import connect
from core.functions import admin_audit, skip_fixes
from core.functions.skip import edges
from core.functions.skip.neighbours import Found
from core.functions.skip_store import SAME, Group

_KEY = "mal_id = %s AND kind = %s AND dub = %s"
_ROW = "episode, duration, op_start, op_end, ed_start, op_from, ed_from, details IS NOT NULL, updated_at"


class NotFound(Exception):
    """Строки краёв серии нет: ни свой поиск, ни поправка зрителя её не заводили — длины файла нет."""


class OtherFile(Exception):
    """У панели другой файл серии, чем у строки краёв (длина дальше SAME)."""


def _sec(tenths: int | None) -> float | None:
    """Десятые — в секунды с одной цифрой; нет — None."""
    return None if tenths is None else round(tenths / 10, 1)


def _pair(start: int | None, end: int | None) -> list[float | None] | None:
    """Опенинг наружу: [начало, конец] (у audio и people край пары бывает null); нет обоих — None."""
    return None if start is None and end is None else [_sec(start), _sec(end)]


def _item(row: tuple, fixes: int) -> dict[str, Any]:
    """Серия для панели из строки _ROW и числа поправок зрителей; updated_at — как в базе (время — у маршрута)."""
    n, duration, op_start, op_end, ed_start, op_from, ed_from, searched, updated_at = row
    op = _pair(op_start, op_end)
    return {"episode": int(n), "duration": _sec(duration), "op": op, "op_from": op_from if op else None,
            "ed": _sec(ed_start), "ed_from": ed_from if ed_start is not None else None, "searched": bool(searched),
            "fixes": fixes, "updated_at": updated_at}


def groups(mal_id: int) -> tuple[str, list[dict[str, Any]]]:
    """Название тайтла из кеша страниц ("" — нет его там) и группы серий тайтла: вид, озвучка, серий со строкой и из
    них с краем админа; порядок — вид, озвучка. Без сети."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT COALESCE(NULLIF(title_ru, ''), title_en, '') FROM aviev_title_pages WHERE mal_id = %s",
                    (mal_id,))
        title = cur.fetchone()
        cur.execute("SELECT kind, dub, COUNT(*), SUM(CASE WHEN op_from = 'admin' OR ed_from = 'admin' THEN 1 ELSE 0"
                    " END) FROM aviev_skip_times WHERE mal_id = %s GROUP BY kind, dub ORDER BY kind, dub", (mal_id,))
        rows = cur.fetchall()
    return ((title[0] or "") if title else "",
            [{"kind": kind, "dub": dub, "episodes": int(n), "admin": int(admin or 0)} for kind, dub, n, admin in rows])


def episodes(group: Group, after: int, limit: int) -> list[dict[str, Any]]:
    """Серии группы с номером больше after по возрастанию, не больше limit, и у каждой — сколько поправок зрителей."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"SELECT {_ROW} FROM aviev_skip_times WHERE {_KEY} AND episode > %s ORDER BY episode LIMIT %s",
                    (*group, after, limit))
        rows = cur.fetchall()
        fixes: dict[int, int] = {}
        if rows:
            cur.execute(f"SELECT episode, COUNT(*) FROM aviev_skip_fixes WHERE {_KEY} AND episode BETWEEN %s AND %s"
                        " GROUP BY episode", (*group, int(rows[0][0]), int(rows[-1][0])))
            fixes = {int(n): int(count) for n, count in cur.fetchall()}
    return [_item(row, fixes.get(int(row[0]), 0)) for row in rows]


def _base(cur: Any, group: Group, episode: int, length: int, details: str | None) -> tuple:
    """Строка краёв (op_start, op_end, ed_start, op_from, ed_from) без админа: свой поиск по details (края до запаса →
    edges.viewer), поверх — согласие зрителей по их поправкам, то же правило, что у skip_fixes.save."""
    try:
        raw = json.loads(details) if details else {}
    except ValueError:  # обрезанные детали — своего края нет
        raw = {}
    found = {key: Found(float(v[0]), float(v[1]), int(v[2]), bool(v[3])) for key, v in raw.items()
             if key in ("op", "ed") and isinstance(v, list) and len(v) == 4}
    audio = edges.viewer(found, length / 10)
    row = (audio.op_start, audio.op_end, audio.ed_start, "audio" if audio.op_start is not None else None,
           "audio" if audio.ed_start is not None else None)
    cur.execute(f"SELECT edge, value FROM aviev_skip_fixes WHERE {_KEY} AND episode = %s", (*group, episode))
    votes: dict[str, list[int]] = {}
    for edge, value in cur.fetchall():
        votes.setdefault(str(edge), []).append(int(value))
    return skip_fixes._people(row, {edge: skip_fixes.agreed(votes.get(edge, [])) for edge in skip_fixes.EDGES}, length)


def _changes(group: Group, length: int, old: tuple, new: tuple) -> dict[str, Any]:
    """Подробности записи журнала: группа, длина файла и только изменившиеся края — было и стало, секунды."""
    out: dict[str, Any] = {"kind": group.kind, "dub": group.dub, "duration": _sec(length)}
    if (old[0], old[1], old[3]) != (new[0], new[1], new[3]):
        out["op"] = {"was": _pair(old[0], old[1]), "now": _pair(new[0], new[1])}
    if (old[2], old[4]) != (new[2], new[4]):
        out["ed"] = {"was": _sec(old[2]), "now": _sec(new[2])}
    return out


def save(admin: int, group: Group, episode: int, duration: int, op: tuple[int, int] | None, ed: int | None,
         now: datetime) -> tuple[dict[str, Any], bool]:
    """Края админа серии, десятые: op — опенинг парой, ed — начало эндинга; None — края админа нет (был — снимается и
    возвращается к краю без админа). duration — длина файла у панели. Строки нет — NotFound, другой файл — OtherFile.
    Ответ — серия для панели и сменились ли края (тогда журнал уже записан той же транзакцией)."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT duration, op_start, op_end, ed_start, op_from, ed_from, details, updated_at"
                    f" FROM aviev_skip_times WHERE {_KEY} AND episode = %s FOR UPDATE", (*group, episode))
        row = cur.fetchone()
        if row is None:
            raise NotFound()
        length, old, details, updated = int(row[0]), tuple(row[1:6]), row[6], row[7]
        if abs(length - duration) > SAME:
            raise OtherFile()
        base = _base(cur, group, episode, length, details) if "admin" in old[3:] else old
        keep_op = (base[0], base[1], base[3]) if old[3] == "admin" else (old[0], old[1], old[3])
        keep_ed = (base[2], base[4]) if old[4] == "admin" else (old[2], old[4])
        op_part = (*op, "admin") if op else keep_op
        ed_part = (ed, "admin") if ed is not None else keep_ed
        new = (op_part[0], op_part[1], ed_part[0], op_part[2], ed_part[1])
        if new != old:
            cur.execute("UPDATE aviev_skip_times SET op_start = %s, op_end = %s, ed_start = %s, op_from = %s,"
                        f" ed_from = %s, updated_at = %s WHERE {_KEY} AND episode = %s", (*new, now, *group, episode))
            admin_audit.audit(cur, admin, "skip.edges", f"skip:{group.mal_id}.{episode}",
                              _changes(group, length, old, new))
            updated = now
        cur.execute(f"SELECT COUNT(*) FROM aviev_skip_fixes WHERE {_KEY} AND episode = %s", (*group, episode))
        fixes = int(cur.fetchone()[0])
        conn.commit()
    return _item((episode, length, *new, details is not None, updated), fixes), new != old
