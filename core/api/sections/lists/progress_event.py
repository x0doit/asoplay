"""
Раздел /account/lists: события плеера — прогресс, «Смотрю», авто-правила списков, время просмотра — и ручной
прогон правила 30 дней.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/api/sections/lists: вход (__init__.py) подключает части по порядку. Сами правила описаны
в core/functions/lists.py. Видимые перемены — своим вкладкам кадром «personal» (часть watch) и «lists»: _tell_watch.
"""
from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, conint

from core.classes.clock import utc_now
from core.classes.db import connect
from core.functions import as_events, lists_sweep, personal_live, title_completion, watch_feed
from core.functions.activity import diary_rows, record_event
from core.functions.lists import auto_add_enabled, auto_complete, fetch_entry, upsert_status
from core.functions.lists_dropped import sweep_dropped_after_30_days
from core.functions.progress import auto_watching_qualified, history_qualified, upsert_episode_progress
from core.functions.sessions import current_user_required
from core.functions.watch_time import watched_seconds

log = logging.getLogger("asoplay.user_lists")

router = APIRouter()


class ProgressEventIn(BaseModel):
    """Событие от плеера: «пользователь смотрел эпизод». Сервер сам решит,
    включать ли auto-rules."""
    mal_id: conint(ge=1, le=10_000_000)
    episode_num: conint(ge=1, le=10_000)
    seconds: conint(ge=0, le=200_000)
    duration: conint(ge=0, le=200_000) = 0
    episodes_total: conint(ge=0, le=10_000) = 0
    title: str = Field("", max_length=500)
    poster_url: str = Field("", max_length=500)


# ---------- auto rules ----------
@router.post("/progress-event")
def progress_event(
    event: ProgressEventIn,
    user: dict[str, Any] = Depends(current_user_required),
) -> dict[str, Any]:
    """Плеер присылает события «продолжаю смотреть». Здесь живёт вся auto-логика
    — мы не заставляем клиента её считать. Возвращаем обновлённое состояние
    тайтла, чтобы плеер мог сразу отразить авто-переход."""
    now = utc_now()
    applied: list[str] = []
    noted = False  # в дневнике новая строка — activity в кадре «personal»
    with connect() as conn:
        cur = conn.cursor()
        before = watch_feed.history_item(conn, user["id"], event.mal_id)  # строка «Продолжить просмотр» до записи

        # 1) Прогресс эпизода пишем всегда — нужен для «resume at position». Если серия фактически досмотрена
        #    (>=92% или до конца <90 сек), все предыдущие серии помечаются как «досмотрено» — чтобы в списке
        #    эпизодов они были подкрашены как пройденные. По ТЗ: если недосмотрел серию N, но завершил N+1 —
        #    N автоматически помечается как досмотренная. Впервые досмотренная серия — событие для соцсети.
        done = upsert_episode_progress(conn, user["id"], event.mal_id, event.episode_num, event.seconds,
                                       event.duration, updated_at=now)

        # watch_history = фид «Продолжить просмотр». Туда попадает реальный
        # просмотр от 5 минут или честно завершённая короткая серия; «просто
        # открыл страницу» не учитывается.
        if history_qualified(event.seconds, event.duration):
            cur.execute(
                """INSERT INTO aviev_watch_history
                    (user_id, mal_id, last_episode, episode_seconds, episode_duration,
                     episodes_total, title, poster_url, updated_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                        last_episode=VALUES(last_episode),
                        episode_seconds=VALUES(episode_seconds),
                        episode_duration=VALUES(episode_duration),
                        episodes_total=IF(VALUES(episodes_total)>0,
                                          VALUES(episodes_total), episodes_total),
                        title=IF(VALUES(title)<>'', VALUES(title), title),
                        poster_url=IF(VALUES(poster_url)<>'', VALUES(poster_url), poster_url),
                        updated_at=VALUES(updated_at)""",
                (
                    user["id"], event.mal_id, event.episode_num,
                    event.seconds, event.duration, event.episodes_total,
                    event.title, event.poster_url, now,
                ),
            )

        current = fetch_entry(conn, user["id"], event.mal_id)
        auto_ok = auto_add_enabled(conn, user["id"])

        # 2) auto-rule: 10 минут или завершённая серия → watching (auto), если нет ручного статуса или стоит
        #    «в планах»: начатый тайтл из планов переходит в «Смотрю», как на MAL. Так и короткие серии не выпадают
        #    из списков только потому, что физически короче 10 минут. «Брошено» от правила 30 дней (auto) — тоже
        #    в «Смотрю», но только по сигналу самого события (resumed): старые серии из SELECT его не снимают, иначе
        #    снимала бы любая точка тайтла. Ручное «Брошено» зритель выбрал сам — оно остаётся.
        cur.execute(
            """SELECT 1
                FROM aviev_episode_progress
                WHERE user_id=%s AND mal_id=%s
                  AND (seconds >= 600 OR (duration > 0 AND seconds >= duration * 0.92))
                LIMIT 1""",
            (user["id"], event.mal_id),
        )
        has_watching_signal = bool(cur.fetchone()) or auto_watching_qualified(
            event.seconds,
            event.duration,
        )
        if auto_ok and has_watching_signal:
            prev_status = current.get("status") if current else None
            prev_source = current.get("status_source") if current else None
            resumed = (prev_status == "dropped" and prev_source == "auto"
                       and auto_watching_qualified(event.seconds, event.duration))
            if (prev_status is None and prev_source != "manual") or prev_status == "planned" or resumed:
                upsert_status(
                    conn, user["id"], event.mal_id,
                    status="watching", source="auto",
                    title=event.title, poster_url=event.poster_url,
                )
                applied.append("watching")
                noted = record_event(
                    conn, user["id"], kind="list_move" if prev_status else "list_add",
                    mal_id=event.mal_id, meta="watching:auto",
                ) or noted

        # 3) auto-rule: последняя серия по каталогу сервера (не число серий от плеера; строгое равенство — у части
        #    источников нумерация сквозная) → completed (auto) по lists.auto_complete: запирают ручная очистка и ручные
        #    completed/dropped/postponed. Событие completed для соцсети — не здесь: его засчитывает сам досмотр.
        last = title_completion.last_episode(cur, event.mal_id)
        is_last = (
            bool(last) and event.episode_num == last
            and event.duration > 30
            and (event.seconds >= event.duration * 0.85
                 or event.seconds >= event.duration - 60)
        )
        if is_last:
            diary = diary_rows(conn, user["id"], event.mal_id)  # complete в дневник пишет само правило
            if auto_complete(conn, user["id"], event.mal_id, title=event.title, poster_url=event.poster_url):
                applied.append("completed")
            noted = noted or diary_rows(conn, user["id"], event.mal_id) != diary

        # 4) activity: базовое событие «продолжаю смотреть» c эпизодом в meta.
        noted = record_event(
            conn, user["id"],
            kind="watch_continue" if event.seconds > 10 else "watch_start",
            mal_id=event.mal_id,
            meta=f"ep={event.episode_num}",
        ) or noted

        # 5) сколько посмотрели за этот час — для «Обзора» в панели
        watched = watched_seconds(int(user["id"]), event.mal_id, event.episode_num, event.seconds)
        if watched:
            try:
                cur.execute(
                    """INSERT INTO aviev_watch_time (hour, seconds) VALUES (%s, %s)
                        ON DUPLICATE KEY UPDATE seconds = seconds + VALUES(seconds)""",
                    (now.replace(minute=0, second=0, microsecond=0), watched),
                )
            except Exception:  # noqa: BLE001 — статистика не должна мешать сохранить прогресс
                log.exception("Could not count the watch time")

        after = watch_feed.history_item(conn, user["id"], event.mal_id)
        conn.commit()
        entry = fetch_entry(conn, user["id"], event.mal_id) or {}
    as_events.wake()
    _tell_watch(user["id"], event.mal_id, before, after, done=bool(done), noted=bool(noted), applied=applied,
                entry=entry)
    return {"applied": applied, "entry": entry}


def _tell_watch(user_id: int, mal_id: int, before: dict[str, Any] | None, after: dict[str, Any] | None, *,
                done: bool, noted: bool, applied: list[str], entry: dict[str, Any]) -> None:
    """После commit — своим вкладкам только видимое: серия впервые досмотрена, тайтл появился в «Продолжить просмотр»
    или сменил там серию (строка до записи против строки после), сработало авто-правило списков, в дневнике новая
    строка. Ход позиции внутри той же серии (раз в 30 с при игре) кадра не даёт: конечную точку пришлёт PUT
    /account/progress, когда плеер встанет."""
    was, now = before or {}, after or {}
    moved = (before is None) != (after is None) or was.get("last_episode") != now.get("last_episode")
    if done or moved or applied or noted:
        personal_live.tell(user_id, "watch", mal_id=mal_id, history=after, activity=noted)
    if applied:
        personal_live.lists(user_id, mal_id, entry or None)


@router.post("/sweep")
def manual_sweep(user: dict[str, Any] = Depends(current_user_required)) -> dict[str, Any]:
    """Диагностическая ручка — пользователь может запустить auto-dropped сам.
    Выполняется только для его записей, не для всей базы; условие — как у прохода по расписанию."""
    with connect() as conn:
        if not auto_add_enabled(conn, user["id"]):
            return {"applied": 0, "note": "auto_add_lists disabled"}
        n = sweep_dropped_after_30_days(conn, utc_now(), user_id=int(user["id"]), on_batch=lists_sweep.announce)
    return {"applied": int(n)}
