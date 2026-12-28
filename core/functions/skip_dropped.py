"""
Пропуск опенинга: край администратора снят пересчётом (другая длина файла) — строка журнала и запись в журнал действий.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Длина файла у строки краёв сменилась дальше SAME (core/functions/skip_store.py) — края админа к прежнему файлу и
снимаются вместе с краями людей: кнопка по старому файлу на новом могла бы вести не туда. Чтобы админ ввёл их заново
по новому файлу, не вспоминая, прежние края и обе длины идут в журнал службы и в журнал действий панели
(core/functions/admin_audit.py) от имени системы, тем же курсором — в транзакции пересчёта. Модуль отдельно от
skip_admin.py: тот импортирует skip_store, а этот зовёт сам skip_store — без цикла импортов.
"""
from __future__ import annotations

import logging
from typing import Any

from core.functions import admin_audit

log = logging.getLogger("asoplay.skip")


def _sec(tenths: int | None) -> float | None:
    """Десятые — в секунды с одной цифрой, как в API; нет — None."""
    return None if tenths is None else round(tenths / 10, 1)


def dropped(cur: Any, group: tuple[int, str, str], episode: int, old: tuple, was: int, now: int) -> bool:
    """Края админа в прежней строке old (op_start, op_end, ed_start, op_from, ed_from — десятые) при смене длины файла
    was → now (десятые): строка журнала и запись skip.edges_dropped тем же курсором. Ответ — был ли край админа."""
    op_start, op_end, ed_start, op_from, ed_from = old
    op = [_sec(op_start), _sec(op_end)] if op_from == "admin" else None
    ed = _sec(ed_start) if ed_from == "admin" else None
    if op is None and ed is None:
        return False
    mal_id, kind, dub = group
    log.info("skip: anime %s episode %s (%s, %s) admin edges dropped: other file; was duration %.1f s, op %s, ed %s; "
             "now duration %.1f s", mal_id, episode, kind, dub, was / 10,
             "null" if op is None else f"[{op[0]}, {op[1]}]", "null" if ed is None else ed, now / 10)
    admin_audit.audit(cur, admin_audit.SYSTEM, "skip.edges_dropped", f"skip:{mal_id}.{episode}",
                      {"kind": kind, "dub": dub, "duration": {"was": _sec(was), "now": _sec(now)}, "op": op, "ed": ed})
    return True
