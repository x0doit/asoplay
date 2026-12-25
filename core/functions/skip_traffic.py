"""
Пропуск опенинга, свой поиск по звуку: окна дня и ночи, трафик закачки по окнам, замок очереди.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Ночь — 00:30–05:00 UTC, как у заполнения картинок (core/functions/image_schedule.py); день — остальное. Трафик —
aviev_skip_traffic по окнам: днём до 1 ГБ, ночью до 4 ГБ, за месяц до 100 ГБ (после неназванного объёма хостинг режет
скорость всем сайтам). Очередь берёт одна задача на все процессы: GET_LOCK на своём соединении — при замене без
простоя второй процесс не качает. Состояние задачи для панели — status. Всё синхронно: вызывают в потоке.
"""
from __future__ import annotations

import contextlib
from datetime import date, datetime, timedelta
from typing import Any

from core.classes.db import connect

LOCK = "asoplay:skip"
NIGHT = ((0, 30), (5, 0))
GB = 10 ** 9
LIMITS = {"day": 1 * GB, "night": 4 * GB}
MONTH = 100 * GB

# Состояние фоновой задачи (core/modules/skip/job.py) для панели: state — off, idle, running, paused, limit, no_ffmpeg
# или busy_lock (очередь у другого процесса); stopped — вид плеера → до какого времени (UTC) он стоит после отказов;
# cut — поправки зрителей своего края на сторону среза (core/functions/skip_fixes.py)
status: dict[str, Any] = {"state": "off", "stopped": {}, "done": 0, "dropped": 0, "failed": 0, "cut": 0}


def is_night(now: datetime) -> bool:
    """Ночное окно (UTC)."""
    (h1, m1), (h2, m2) = NIGHT
    return (h1, m1) <= (now.hour, now.minute) < (h2, m2)


def window(now: datetime) -> tuple[date, str]:
    """Окно трафика: дата и часть. Ночь — того же числа; день — до 00:30 следующего числа."""
    return (now - timedelta(hours=NIGHT[0][0], minutes=NIGHT[0][1])).date(), "night" if is_night(now) else "day"


def window_end(now: datetime) -> datetime:
    """Начало следующего окна: ближайшие 00:30 или 05:00 после now."""
    marks = [now.replace(hour=h, minute=m, second=0, microsecond=0) + timedelta(days=d)
             for d in (0, 1) for h, m in NIGHT]
    return min(mark for mark in marks if mark > now)


def spent(now: datetime) -> tuple[int, int]:
    """Байты закачки: в окне now и за месяц его даты."""
    day, part = window(now)
    first = day.replace(day=1)
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT COALESCE(SUM(CASE WHEN day = %s AND part = %s THEN bytes ELSE 0 END), 0),"
                    " COALESCE(SUM(bytes), 0) FROM aviev_skip_traffic WHERE day >= %s AND day < %s",
                    (day, part, first, (first + timedelta(days=32)).replace(day=1)))
        used, month = cur.fetchone()
    return int(used), int(month)


def room(now: datetime) -> int:
    """Сколько байт ещё можно скачать в окне now, не выходя за предел окна и месяца."""
    used, month = spent(now)
    return min(LIMITS[window(now)[1]] - used, MONTH - month)


def spend(now: datetime, size: int) -> None:
    """Прибавить байты закачки к окну now."""
    if size > 0:
        with connect() as conn:
            conn.cursor().execute("INSERT INTO aviev_skip_traffic (day, part, bytes) VALUES (%s, %s, %s)"
                                  " ON DUPLICATE KEY UPDATE bytes = bytes + VALUES(bytes)", (*window(now), size))
            conn.commit()


def take_lock() -> contextlib.ExitStack | None:
    """Замок очереди на своём соединении (мимо пула): взят — ExitStack, закрыть — отпустить; у другого — None."""
    stack = contextlib.ExitStack()
    try:
        conn = stack.enter_context(connect(own=True))
        cur = conn.cursor()
        cur.execute("SELECT GET_LOCK(%s, 0)", (LOCK,))
        if (cur.fetchone() or (0,))[0] == 1:
            stack.callback(_release, cur)
            return stack
    except BaseException:
        stack.close()
        raise
    stack.close()
    return None


def _release(cur: Any) -> None:
    """Отпустить замок; соединение умерло — замок ушёл вместе с ним."""
    with contextlib.suppress(Exception):
        cur.execute("SELECT RELEASE_LOCK(%s)", (LOCK,))
