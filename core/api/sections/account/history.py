"""
Раздел /account/history: «Продолжить просмотр» — лента «Смотрю». После записи, крестика и «Очистить весь список» —
кадр «personal» во все вкладки человека (core/functions/personal_live.py): часть watch со строкой тайтла, как в этой
ленте, или watch_cleared.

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
from core.functions.progress import upsert_episode_progress
from core.functions.sessions import current_user_required
from core.functions.watch_history import sync_watch_history_from_progress

router = APIRouter()


class HistoryIn(BaseModel):
    """Точка просмотра для «Смотрю»: серия, позиция в ней и что показывать в карточке."""

    mal_id: conint(ge=1, le=10_000_000)
    title: str = Field("", max_length=500)
    poster_url: str = Field("", max_length=500)
    last_episode: conint(ge=1, le=10_000) = 1
    episode_seconds: conint(ge=0, le=200_000) = 0
    episode_duration: conint(ge=0, le=200_000) = 0
    episodes_total: conint(ge=0, le=10_000) = 0


@router.get("/history")
def history_list(user: dict[str, Any] = Depends(current_user_required)) -> list[dict[str, Any]]:
    """GET /account/history — «Продолжить просмотр»: последняя точка каждого тайтла, свежие первыми. Запрос —
    core/functions/watch_feed.py, тот же и для строки тайтла в кадре «personal»."""
    with connect() as conn:
        return watch_feed.history_rows(conn, user["id"])


@router.put("/history/{mal_id}")
def history_upsert(
    mal_id: int,
    payload: HistoryIn,
    user: dict[str, Any] = Depends(current_user_required),
) -> dict[str, Any]:
    """PUT /account/history/{mal_id} — записать точку просмотра; «Смотрю» обновится по прогрессу."""
    if mal_id != payload.mal_id:
        raise HTTPException(400, "mal_id mismatch")
    stamp = utc_now()
    with connect() as conn:
        upsert_episode_progress(
            conn,
            user["id"],
            mal_id,
            payload.last_episode,
            payload.episode_seconds,
            payload.episode_duration,
            updated_at=stamp,
        )
        sync_watch_history_from_progress(
            conn,
            user["id"],
            mal_id,
            episode_num=payload.last_episode,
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


@router.delete("/history/{mal_id}")
def history_remove(mal_id: int, user: dict[str, Any] = Depends(current_user_required)) -> dict[str, Any]:
    """DELETE /account/history/{mal_id} — убрать тайтл из «Смотрю» вместе с его прогрессом."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(
            "DELETE FROM aviev_watch_history WHERE user_id=%s AND mal_id=%s",
            (user["id"], mal_id),
        )
        cur.execute(
            "DELETE FROM aviev_episode_progress WHERE user_id=%s AND mal_id=%s",
            (user["id"], mal_id),
        )
        conn.commit()
    personal_live.tell(user["id"], "watch", mal_id=mal_id, history=None)  # тайтла в ленте больше нет
    return {"ok": True}


@router.delete("/history")
def history_clear_all(user: dict[str, Any] = Depends(current_user_required)) -> dict[str, Any]:
    """Полная очистка «Продолжить просмотр» текущего пользователя.
    Удаляет и watch_history, и episode_progress. Списки (aviev_user_lists)
    не трогает — это отдельная модель и очищается через /my/lists."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM aviev_watch_history WHERE user_id=%s", (user["id"],))
        n_history = cur.rowcount
        cur.execute("DELETE FROM aviev_episode_progress WHERE user_id=%s", (user["id"],))
        n_progress = cur.rowcount
        conn.commit()
    personal_live.tell(user["id"], "watch_cleared")
    return {"ok": True, "history_cleared": int(n_history or 0), "progress_cleared": int(n_progress or 0)}
