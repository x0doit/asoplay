"""
Правило 30 дней в списках: auto-«Смотрю» после 30 дней простоя становится auto-«Брошено».

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Проход по всей базе по расписанию запускает core/functions/lists_sweep.py, проход одного человека — раздел
POST /account/lists/sweep (core/api/sections/lists/progress_event.py). Запись списка для кадра и сигнал соцсети —
общие со списками: row_to_public и changed из core/functions/lists.py. В активность перенос не пишется — почему,
сказано в docstring core/functions/lists.py.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Callable

from core.functions.lists import changed, row_to_public

SWEEP_DAYS = 30
SWEEP_BATCH = 500


# Кандидат — одно условие и для выборки, и для UPDATE: правка между ними (ручной статус, новая серия, выключенное
# автодобавление) строку уже не перенесёт. Простой — и в списке, и в плеере: запись не менялась 30 дней и ни одной
# серии этого тайтла за 30 дней. Только auto-«Смотрю» и только у тех, кто не выключил автодобавление. Обход — по ключу
# (user_id, mal_id) после курсора: строка, которую UPDATE не взял, назад не вернётся, и проход кончается всегда.
_SWEEP_CANDIDATE = """l.status = 'watching' AND l.status_source = 'auto' AND l.updated_at < %s
       AND NOT EXISTS (SELECT 1 FROM aviev_episode_progress p
                        WHERE p.user_id = l.user_id AND p.mal_id = l.mal_id AND p.updated_at >= %s)
       AND COALESCE((SELECT s.auto_add_lists FROM aviev_account_settings s WHERE s.user_id = l.user_id), 1) = 1"""
_SWEEP_UPDATE = f"""UPDATE aviev_user_lists l SET l.status = 'dropped', l.updated_at = %s
     WHERE l.user_id = %s AND l.mal_id = %s AND {_SWEEP_CANDIDATE}"""


def _sweep_select(user_id: int | None, after: tuple[int, int] | None) -> str:
    """Следующая пачка кандидатов: по всей базе или у одного человека, после курсора."""
    scope = ""
    if user_id is not None:
        scope = " AND l.user_id = %s" + (" AND l.mal_id > %s" if after else "")
    elif after:
        scope = " AND (l.user_id > %s OR (l.user_id = %s AND l.mal_id > %s))"
    return f"""SELECT l.user_id, l.mal_id, l.is_favorite, l.title, l.poster_url, l.added_at
      FROM aviev_user_lists l
     WHERE {_SWEEP_CANDIDATE}{scope}
     ORDER BY l.user_id, l.mal_id
     LIMIT %s"""


def sweep_dropped_after_30_days(conn, now: datetime, *, user_id: int | None = None, batch: int = SWEEP_BATCH,
                                on_batch: Callable[[list[tuple[int, dict[str, Any]]]], None] | None = None,
                                stop: Callable[[], bool] | None = None) -> int:
    """Переводит auto-«Смотрю» после 30 дней простоя в auto-«Брошено»: по всей базе или у одного человека.

    Пачками по batch строк, каждая — своим commit; после commit — on_batch([(user_id, запись списка), …]) с тем,
    что перенесено. stop() между пачками прерывает проход. Manual-статусы не трогает. Вернёт, сколько перенесено.
    """
    now = now.replace(microsecond=0)
    cutoff = now - timedelta(days=SWEEP_DAYS)
    cur = conn.cursor()
    after: tuple[int, int] | None = None
    moved = 0
    while not (stop and stop()):
        if user_id is not None:
            scope = (user_id, after[1]) if after else (user_id,)
        else:
            scope = (after[0], after[0], after[1]) if after else ()
        cur.execute(_sweep_select(user_id, after), (cutoff, cutoff, *scope, batch))
        rows = cur.fetchall()
        if not rows:
            break
        entries = []
        for uid, mal_id, is_fav, title, poster, added_at in rows:
            cur.execute(_SWEEP_UPDATE, (now, uid, mal_id, cutoff, cutoff))
            if cur.rowcount:
                entries.append((int(uid), row_to_public(
                    (uid, mal_id, "dropped", "auto", is_fav, title, poster, added_at, now))))
        conn.commit()
        moved += len(entries)
        for uid in {uid for uid, _ in entries}:
            changed(uid)
        if entries and on_batch:
            on_batch(entries)
        if len(rows) < batch:
            break
        after = (int(rows[-1][0]), int(rows[-1][1]))
    return moved
