"""
Админ-API: хранилище картинок /proxy/img — сводка и удаление картинок тайтла.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/admin: вход router.py подключает части по порядку. Хранилище — core/classes/image_store.py, уборка —
core/functions/image_cleanup.py, наполнение заранее — core/functions/image_fill.py. Картинки тайтла — его постер,
баннер и персонажи из наполнения (по mal_id) и постер MAL в других размерах, скачанный при показе. Отметку «тайтл
наполнен» удаление не трогает: ночь картинки не вернёт, а показ скачает нужную сам. Наполнение — без скрытых
тайтлов; done и failed — с запуска, backfill — по отметкам.
"""
from __future__ import annotations

import asyncio
import re
from typing import Any

from fastapi import APIRouter, Depends

from core.admin.audit import audit, unix
from core.admin.auth import AdminError, admin_user, ok
from core.admin.titles import MAL_MAX
from core.classes import image_store
from core.classes.db import connect
from core.functions import image_cleanup, image_fill, image_titles, image_upkeep

router = APIRouter()

_MAL_POSTER = re.compile(r"^(https://cdn\.myanimelist\.net/images/anime/\d+/\d+)[a-z]?\.(?:jpg|webp)(?:\?.*)?$")


def _stats() -> dict[str, Any]:
    """Число файлов, объём, предел, срок, самая давняя отметка показа и последняя уборка."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT COUNT(*), COALESCE(SUM(bytes), 0), MIN(shown_at) FROM aviev_image_store")
        files, size, oldest = cur.fetchone()
    return {"files": int(files), "bytes": int(size), "limit_bytes": image_store.LIMIT,
            "expire_days": image_cleanup.EXPIRE.days, "oldest_shown_at": unix(oldest), "cleanup": image_cleanup.last()}


def _purge(mal_id: int, admin: int) -> dict[str, int]:
    """Удалить картинки тайтла и записать это в журнал."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT img_key, type, bytes, url, kind FROM aviev_image_store WHERE mal_id = %s", (mal_id,))
        rows = list(cur.fetchall())
        bases = {m.group(1) for *_, url, kind in rows if kind == "poster" and (m := _MAL_POSTER.match(url))}
        for base in sorted(bases):
            cur.execute("SELECT img_key, type, bytes, url, kind FROM aviev_image_store"
                        " WHERE mal_id IS NULL AND url LIKE %s", (base.replace("_", r"\_") + "%",))
            rows += [row for row in cur.fetchall() if (m := _MAL_POSTER.match(row[3])) and m.group(1) == base]
    files = image_upkeep.remove(rows)
    image_store.load_total()
    result = {"mal_id": mal_id, "files": files, "bytes": sum(int(row[2]) for row in rows)}
    with connect() as conn:
        audit(conn.cursor(), admin, "images.title_purge", f"title:{mal_id}",
              {"files": result["files"], "bytes": result["bytes"]})
        conn.commit()
    image_upkeep.announce(force=True)
    return result


@router.get("/images")
async def images_get(_admin: int = Depends(admin_user)) -> dict[str, Any]:
    """GET /api/admin/images — сводка хранилища и наполнения; наполнение кончилось, когда у всех известных тайтлов
    есть постер, а очередь пуста (done)."""
    data = await asyncio.to_thread(_stats)
    fill = image_fill.state()
    backfill = await asyncio.to_thread(image_titles.progress)
    if fill["state"] == "idle" and backfill["total"] and backfill["done"] >= backfill["total"]:
        fill["state"] = "done"
    data["fill"] = {**fill, "backfill": backfill}
    return ok(data)


@router.delete("/images/titles/{mal_id}")
def images_title_delete(mal_id: int, admin: int = Depends(admin_user)) -> dict[str, Any]:
    """DELETE /api/admin/images/titles/{mal_id} — удалить картинки тайтла; их нет — files 0."""
    if not 0 < mal_id < MAL_MAX:
        raise AdminError(422, "validation_failed", "Неверный номер MAL")
    return ok(_purge(mal_id, admin))
