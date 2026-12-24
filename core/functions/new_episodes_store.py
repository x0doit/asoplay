"""
Уведомления о новых сериях (core/functions/new_episodes.py), часть: строки тайтлов в aviev_episode_notices и когда
спрашивать источник.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Срок (due_at) — выход следующей серии по карточке Shikimori: до него источник не спрашивают. Срок прошёл — окно
опроса: раз в 30 минут, большой список (больше BIG видео, около 1 МБ ответа) — раз в 2 часа. Окно держится, пока
источник не покажет новую серию, даже если карточка уже ждёт следующую; через 3 дня без серии — опрос раз в 6 часов,
пока серия не появится у источника. Раз в 6 часов спрашивают и тайтл без срока (расписание неизвестно), и тот,
которого у источника нет. Первый взгляд — сразу: номер запоминается без рассылки. Тайтл вышел (released) — опрос
только в окне после его последней серии. Всё — в потоке.
"""
from __future__ import annotations

import contextlib
import dataclasses
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from core.classes.db import connect
from core.functions.new_episodes_source import Card

LOCK = "asoplay:new_episodes"
STEP, STEP_BIG, STEP_SLOW = timedelta(minutes=30), timedelta(hours=2), timedelta(hours=6)
SLOW_AFTER = timedelta(days=3)
BIG = 1800  # видео в списке: около 1 МБ ответа (570 байт на видео, замер 02.11)
COLUMNS = "mal_id, episode, pending, found_at, due_at, checked_at, videos, sent_at"


@dataclass
class Row:
    """Строка aviev_episode_notices; смысл полей — в миграции 2026-12-24_episode_notices.sql."""
    mal_id: int
    episode: int = 0
    pending: int | None = None
    found_at: datetime | None = None
    due_at: datetime | None = None
    checked_at: datetime | None = None
    videos: int = 0
    sent_at: datetime | None = None


def plan(row: Row, card: Card, now: datetime) -> bool:
    """Спросить ли источник сейчас; срок строки при этом сдвигается по карточке: следующая серия впереди, а срока нет
    или он ещё впереди — срок = она. Прошедший срок стоит, пока серия не найдётся (_poll его снимает)."""
    ahead = card.next_at if card.next_at is not None and card.next_at > now else None
    if ahead is not None and (row.due_at is None or now < row.due_at):
        row.due_at = ahead
    if row.checked_at is None:  # первый взгляд
        return True
    if row.due_at is not None and now < row.due_at:
        return False
    if card.status != "ongoing" and (row.due_at is None or now >= row.due_at + SLOW_AFTER):
        return False
    return now >= row.checked_at + step(row, now)


def step(row: Row, now: datetime) -> timedelta:
    """Шаг опроса: без срока, через SLOW_AFTER после него и для тайтла, которого у источника нет, — STEP_SLOW;
    большой список — STEP_BIG; иначе STEP."""
    if row.due_at is None or now >= row.due_at + SLOW_AFTER or not row.episode:
        return STEP_SLOW
    return STEP_BIG if row.videos > BIG else STEP


def watched() -> list[int]:
    """Тайтлы, которые у кого-то в «Смотрю»."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT DISTINCT mal_id FROM aviev_user_lists WHERE status = 'watching' ORDER BY mal_id")
        return [int(row[0]) for row in cur.fetchall()]


def rows() -> dict[int, Row]:
    """Все строки по номеру MAL."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"SELECT {COLUMNS} FROM aviev_episode_notices")
        return {int(row[0]): Row(*row) for row in cur.fetchall()}


def save(row: Row) -> None:
    """Записать строку тайтла целиком."""
    with connect() as conn:
        conn.cursor().execute(f"REPLACE INTO aviev_episode_notices ({COLUMNS}) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                              dataclasses.astuple(row))
        conn.commit()


def take_lock() -> contextlib.ExitStack | None:
    """Замок круга: своё соединение мимо пула держит его, пока круг не закроет стопку (замок уходит вместе с
    соединением); замок у другого процесса — None."""
    stack = contextlib.ExitStack()
    try:
        conn = stack.enter_context(connect(own=True))
        cur = conn.cursor()
        cur.execute("SELECT GET_LOCK(%s, 0)", (LOCK,))
        if (cur.fetchone() or (0,))[0] == 1:
            stack.callback(_release, conn)
            return stack
    except BaseException:
        stack.close()
        raise
    stack.close()
    return None


def _release(conn: Any) -> None:
    """Снять замок круга; соединение умерло — замок снят вместе с ним."""
    with contextlib.suppress(Exception):
        conn.cursor().execute("SELECT RELEASE_LOCK(%s)", (LOCK,))
