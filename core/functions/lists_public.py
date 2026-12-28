"""
Списки человека в открытом профиле: сколько тайтлов в каждом статусе и в избранном (counts_for) и записи одного
статуса или избранного (items_for).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Их берут раздел /profile/… (core/api/sections/profile.py) и страница /@handle (core/modules/profile_pages.py); скрыты
ли списки от того, кто смотрит, решают они. Соединение с базой функции открывают сами, в отличие от остального кода
списков (core/functions/lists.py, оттуда же STATUSES).
"""
from __future__ import annotations

from typing import Any

from core.classes.db import connect
from core.functions.lists import STATUSES


def counts_for(user_id: int) -> dict[str, int]:
    """Сколько тайтлов у человека в каждом статусе и в избранном — для публичного профиля."""
    out = {s: 0 for s in STATUSES}
    out["favorite"] = 0
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(
            """SELECT status, COUNT(*) FROM aviev_user_lists
                WHERE user_id=%s AND status IS NOT NULL GROUP BY status""",
            (user_id,),
        )
        for status, n in cur.fetchall():
            if status in out:
                out[status] = int(n)
        cur.execute(
            "SELECT COUNT(*) FROM aviev_user_lists WHERE user_id=%s AND is_favorite=1",
            (user_id,),
        )
        out["favorite"] = int(cur.fetchone()[0] or 0)
    return out


def items_for(user_id: int, status: str | None) -> list[dict[str, Any]]:
    """Записи одного статуса или избранного (status="favorite"), до 200, свежие сверху — для публичного профиля;
    другой status — пусто."""
    with connect() as conn:
        cur = conn.cursor()
        if status == "favorite":
            cur.execute(
                """SELECT mal_id, status, status_source, is_favorite,
                          title, poster_url, updated_at
                    FROM aviev_user_lists
                    WHERE user_id=%s AND is_favorite=1
                    ORDER BY updated_at DESC LIMIT 200""",
                (user_id,),
            )
        elif status in STATUSES:
            cur.execute(
                """SELECT mal_id, status, status_source, is_favorite,
                          title, poster_url, updated_at
                    FROM aviev_user_lists
                    WHERE user_id=%s AND status=%s
                    ORDER BY updated_at DESC LIMIT 200""",
                (user_id, status),
            )
        else:
            return []
        rows = cur.fetchall()
    return [
        {
            "mal_id": int(r[0]),
            "status": r[1],
            "status_source": r[2],
            "is_favorite": bool(r[3]),
            "title": r[4] or "",
            "poster_url": r[5] or "",
            "updated_at": r[6].isoformat() if r[6] else None,
        }
        for r in rows
    ]
