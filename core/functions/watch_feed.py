"""
«Продолжить просмотр»: один запрос и для GET /account/history (core/api/sections/account/history.py), и для части
watch кадра «personal» (core/functions/personal_live.py) — строка тайтла в кадре та же, что в ленте.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
from __future__ import annotations

from typing import Any

# Источник правды для ленты — последняя точка episode_progress по тайтлу. Порог в 5 минут действует на сам тайтл: если
# человек уже однажды реально посмотрел от 5 минут, лента показывает и более свежую точку (например, 2 минуты следующей
# серии). Так лента восстанавливается из progress, даже если watch_history ранее не успел записаться. {title} — пусто
# для всей ленты или « AND mal_id=%s» для одного тайтла: окно ROW_NUMBER делится по тайтлу, поэтому строка тайтла та же.
_FEED_SQL = """WITH latest_progress AS (
        SELECT mal_id, episode_num, seconds, duration, updated_at
        FROM (
            SELECT mal_id, episode_num, seconds, duration, updated_at,
                   ROW_NUMBER() OVER (
                       PARTITION BY mal_id
                       ORDER BY updated_at DESC, episode_num DESC
                   ) AS rn
            FROM aviev_episode_progress
            WHERE user_id=%s{title}
        ) ranked
        WHERE rn = 1
    ),
    qualified_titles AS (
        SELECT DISTINCT mal_id
        FROM aviev_episode_progress
        WHERE user_id=%s{title}
          AND (seconds >= 300 OR (duration > 0 AND seconds >= duration * 0.92))
        UNION DISTINCT
        SELECT mal_id
        FROM aviev_watch_history
        WHERE user_id=%s{title}
          AND (episode_seconds >= 300 OR (episode_duration > 0 AND episode_seconds >= episode_duration * 0.92))
    )
    SELECT p.mal_id,
           p.episode_num,
           p.seconds,
           p.duration,
           IFNULL(h.episodes_total, 0) AS episodes_total,
           COALESCE(NULLIF(h.title, ''), NULLIF(ul.title, ''), '') AS title,
           COALESCE(NULLIF(h.poster_url, ''), NULLIF(ul.poster_url, ''), '') AS poster_url,
           p.updated_at
    FROM latest_progress p
    JOIN qualified_titles q ON q.mal_id = p.mal_id
    LEFT JOIN aviev_watch_history h
           ON h.user_id=%s AND h.mal_id=p.mal_id
    LEFT JOIN aviev_user_lists ul
           ON ul.user_id=%s AND ul.mal_id=p.mal_id
    ORDER BY p.updated_at DESC"""


def history_rows(conn, user_id: int, mal_id: int | None = None) -> list[dict[str, Any]]:
    """Лента «Продолжить просмотр» человека, свежие первыми (как отдаёт GET /account/history); mal_id — только строка
    этого тайтла, та же, что в полной ленте."""
    one = (user_id,) if mal_id is None else (user_id, mal_id)
    cur = conn.cursor()
    cur.execute(_FEED_SQL.format(title="" if mal_id is None else " AND mal_id=%s"), one * 3 + (user_id, user_id))
    return [
        {
            "mal_id": int(r[0]),
            "last_episode": int(r[1] or 1),
            "episode_seconds": int(r[2] or 0),
            "episode_duration": int(r[3] or 0),
            "episodes_total": int(r[4] or 0),
            "title": r[5] or "",
            "poster_url": r[6] or "",
            "updated_at": r[7].isoformat() if r[7] else None,
        }
        for r in cur.fetchall()
    ]


def history_item(conn, user_id: int, mal_id: int) -> dict[str, Any] | None:
    """Строка тайтла в «Продолжить просмотр» — элемент GET /account/history — или None: тайтла в ленте нет."""
    rows = history_rows(conn, user_id, mal_id)
    return rows[0] if rows else None
