"""
Админ-API: журнал действий — список для панели.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/admin: вход router.py подключает части по порядку. Запись делают части, которые что-то меняют, — в той
же транзакции, что и само изменение; сама запись (audit, DETAILS_MAX) — в core/functions/admin_audit.py: её зовут
и функции слоя functions, а части админки берут её отсюда, как раньше. Здесь же время журнала: UTC без пояса в
базе, Unix-секунды в ответах.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends

from core.admin import auth
from core.admin.auth import _after, _page, admin_user, ok
from core.classes.db import connect
from core.functions import site_settings
from core.functions.admin_audit import DETAILS_MAX, audit  # noqa: F401 — части админки берут их отсюда

router = APIRouter()


def unix(value: datetime | None) -> int | None:
    """Время из базы (UTC) — в Unix-секунды для панели."""
    return int(value.replace(tzinfo=timezone.utc).timestamp()) if value else None


@router.get("/audit")
def audit_list(cursor: str = "", _admin: int = Depends(admin_user)) -> dict[str, Any]:
    """GET /api/admin/audit — журнал, свежие записи первыми, по странице за раз."""
    after = _after(cursor)
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(
            "SELECT id, user_id, action, target, details, at FROM aviev_admin_audit"
            + (" WHERE id < %s" if after else "") + " ORDER BY id DESC LIMIT %s",
            (after, auth.PAGE + 1) if after else (auth.PAGE + 1,),
        )
        rows = cur.fetchall()
    items = [{"id": int(i), "user_id": int(u), "action": a, "target": t, "details": site_settings.parse_json(d) or {},
              "at": unix(at)} for i, u, a, t, d, at in rows]
    return ok(_page(items))
