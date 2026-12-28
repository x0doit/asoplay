"""
Журнал действий для панели (aviev_admin_audit): запись — в той же транзакции, что и само изменение.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Пишут части админ-API (core/admin берёт запись отсюда), края администратора для поиска опенинга
(core/functions/skip_admin.py) и сам AsoPlay: снятие краёв админа пересчётом при другой длине файла
(core/functions/skip_dropped.py) — от имени системы, user_id SYSTEM. Модуль в functions, а не в core/admin: запись
зовут и функции этого слоя, а core/admin выше. Список журнала для панели — core/admin/audit.py.
"""
from __future__ import annotations

import json
from typing import Any

from core.classes.clock import utc_now

DETAILS_MAX = 2000  # столько знаков JSON подробностей влезает в запись журнала
SYSTEM = 0  # user_id записей самого AsoPlay: у администраторов id от 1 (core/admin/auth.py), журнал стирание не трогает


def audit(cur: Any, user_id: int, action: str, target: str, details: dict[str, Any] | None = None) -> None:
    """Записать действие в той же транзакции, что и само изменение. Не влезает в DETAILS_MAX символов — вместо
    обрезанного (и уже не JSON) — что именно меняли."""
    text = json.dumps(details or {}, ensure_ascii=False)
    if len(text) > DETAILS_MAX:
        text = json.dumps({"changed": sorted(details or {})}, ensure_ascii=False)[:DETAILS_MAX]
    cur.execute(
        "INSERT INTO aviev_admin_audit (user_id, action, target, details, at) VALUES (%s, %s, %s, %s, %s)",
        (user_id, action, target[:128], text, utc_now()),
    )
