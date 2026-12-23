"""
Раздел /account/progress: позиции в сериях и «не смотрел». После записи — кадр «personal» во все вкладки человека
(core/functions/personal_live.py): часть watch со строкой тайтла в «Продолжить просмотр»; статус, который «не смотрел»
поправил в списках, — прежним кадром «lists».

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/api/sections/account: вход (__init__.py) подключает части по порядку.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, conint

from core.classes.clock import utc_now
from core.classes.db import connect
from core.functions import as_events, personal_live, watch_feed
from core.functions.activity import diary_rows
from core.functions.lists import fetch_entry
from core.functions.progress import progress_rows_for_title, upsert_episode_progress
from core.functions.sessions import current_user_required
from core.functions.watch_history import (
    adjust_auto_list_status_after_unwatch, history_row_for_title, resync_watch_history_from_latest_progress,
    sync_watch_history_from_progress,
)

router = APIRouter()


class ProgressIn(BaseModel):
    """Позиция в серии от плеера и что показывать в «Смотрю»."""

    episode_num: conint(ge=1, le=10_000)
    seconds: conint(ge=0, le=200_000)
    duration: conint(ge=0, le=200_000) = 0
    title: str = Field("", max_length=500)
    poster_url: str = Field("", max_length=500)
    episodes_total: conint(ge=0, le=10_000) = 0


@router.get("/progress/{mal_id}")
def progress_for_title(
    mal_id: int,
    user: dict[str, Any] = Depends(current_user_required),
) -> list[dict[str, Any]]:
    """GET /account/progress/{mal_id} — позиции во всех сериях тайтла: seconds — дальняя точка, last_seconds — где
    остановился."""
    with connect() as conn:
        return progress_rows_for_title(conn, user["id"], mal_id)


@router.put("/progress/{mal_id}")
def progress_upsert(
    mal_id: int,
    payload: ProgressIn,
    user: dict[str, Any] = Depends(current_user_required),
) -> dict[str, Any]:
    """PUT /account/progress/{mal_id} — записать позицию в серии и обновить «Смотрю»."""
    stamp = utc_now()
    with connect() as conn:
        upsert_episode_progress(
            conn,
            user["id"],
            mal_id,
            payload.episode_num,
            payload.seconds,
            payload.duration,
            updated_at=stamp,
        )
        sync_watch_history_from_progress(
            conn,
            user["id"],
            mal_id,
            episode_num=payload.episode_num,
            title=payload.title,
            poster_url=payload.poster_url,
            episodes_total=int(payload.episodes_total or 0),
            updated_at=stamp,
        )
        item = watch_feed.history_item(conn, user["id"], mal_id)
        conn.commit()
    as_events.wake()  # впервые досмотренная серия — уже в очереди соцсети (upsert_episode_progress)
    personal_live.tell(user["id"], "watch", mal_id=mal_id, history=item)
    return {"ok": True}


@router.delete("/progress/{mal_id}/{episode_num}")
def progress_unwatch_episode(
    mal_id: int,
    episode_num: int,
    user: dict[str, Any] = Depends(current_user_required),
) -> dict[str, Any]:
    """DELETE /account/progress/{mal_id}/{episode_num} — «не смотрел»: стереть серию из прогресса, дневника,
    «Смотрю» и поправить авто-статус в списках."""
    if episode_num < 1 or episode_num > 10_000:
        raise HTTPException(400, "episode_num out of range")

    with connect() as conn:
        cur = conn.cursor()
        old_history = history_row_for_title(conn, user["id"], mal_id) or {}
        episodes_total = int(old_history.get("episodes_total") or 0)
        listed = fetch_entry(conn, user["id"], mal_id)  # запись списка и строки дневника — до «не смотрел»
        diary = diary_rows(conn, user["id"], mal_id)

        cur.execute(
            """DELETE FROM aviev_episode_progress
                WHERE user_id=%s AND mal_id=%s AND episode_num=%s""",
            (user["id"], mal_id, episode_num),
        )
        removed_progress = int(cur.rowcount or 0)

        cur.execute(
            """DELETE FROM aviev_activity
                WHERE user_id=%s AND mal_id=%s
                  AND kind IN ('watch_start', 'watch_continue')
                  AND meta=%s""",
            (user["id"], mal_id, f"ep={episode_num}"),
        )
        removed_activity = int(cur.rowcount or 0)

        watch = resync_watch_history_from_latest_progress(conn, user["id"], mal_id)
        entry = adjust_auto_list_status_after_unwatch(
            conn,
            user["id"],
            mal_id,
            removed_episode=episode_num,
            episodes_total=episodes_total,
        )
        progress = progress_rows_for_title(conn, user["id"], mal_id)
        item = watch_feed.history_item(conn, user["id"], mal_id)
        noted = diary_rows(conn, user["id"], mal_id) != diary  # стёрты watch_* серии, а с ними и complete, list_add
        conn.commit()
    personal_live.tell(user["id"], "watch", mal_id=mal_id, history=item, activity=noted)
    if (listed is None) != (entry is None) or (listed or {}).get("status") != (entry or {}).get("status"):
        personal_live.lists(user["id"], mal_id, entry)

    return {
        "ok": True,
        "removed_episode": episode_num,
        "removed_progress": removed_progress,
        "removed_activity": removed_activity,
        "progress": progress,
        "watch": watch,
        "entry": entry,
    }
