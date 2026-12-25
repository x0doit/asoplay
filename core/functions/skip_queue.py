"""
Пропуск опенинга, свой поиск по звуку: очередь серий (aviev_skip_queue) и строка панели.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Страница (/src/skip), пока края серии N не все, ставит N−1…N+2 днём и N−2 ночью, кроме серий с отпечатками; ночью
ещё новые серии тайтлов из «Смотрю» (aviev_episode_notices, их находит core/functions/new_episodes.py) — группам, у
которых уже есть отпечатки.
Берёт серии фоновая задача (core/modules/skip/job.py) по тайтлу за заход; окна, трафик и замок —
core/functions/skip_traffic.py. Уборка — раз в сутки после ночи: отпечатки, не нужные пересчёту KEEP_PRINTS дней,
брошенные серии через KEEP_DEAD дней (их снова можно поставить), трафик старше KEEP_TRAFFIC дней; края и поправки
зрителей остаются. Всё, кроме wake и wait, синхронно: вызывают в потоке.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
from datetime import datetime, timedelta
from typing import Any, NamedTuple

from core.classes.clock import utc_now
from core.classes.db import connect
from core.functions import image_upkeep, site_settings, skip_switch, skip_traffic
from core.functions.skip_store import Group

log = logging.getLogger("asoplay.skip")

TRIES = 3          # неудачных попыток у серии, потом — до уборки
DEAD = 255         # брошенная серия: строка не даёт поставить её снова до уборки
RETRY = timedelta(hours=1)
TITLE_ITEMS = 20   # серий тайтла за заход: список тайтла у источника берётся один раз на заход
CLEANUP = "skip_cleanup"  # имя уборки в aviev_task_runs
KEEP_PRINTS, KEEP_DEAD, KEEP_TRAFFIC = 90, 7, 62  # дней

_wake = asyncio.Event()


class Item(NamedTuple):
    """Серия в очереди: группа, номер, откуда (reason) и неудачных попыток."""
    group: Group
    episode: int
    reason: str
    tries: int


def wake() -> None:
    """Сказать задаче, что в очереди новое (из цикла событий)."""
    _wake.set()


async def wait(seconds: float) -> None:
    """Ждать seconds или пока не скажут wake."""
    with contextlib.suppress(asyncio.TimeoutError):
        await asyncio.wait_for(_wake.wait(), seconds)
    _wake.clear()


def add(group: Group, wanted: list[tuple[int, bool, str]], now: datetime) -> int:
    """Поставить серии группы: (номер, только ночью, откуда). Серия уже в очереди — остаётся, ночная становится
    дневной, если её просят днём; брошенная не возвращается до уборки. Ответ — сколько строк новых или изменённых."""
    if not wanted:
        return 0
    with connect() as conn:
        cur = conn.cursor()
        cur.executemany(
            "INSERT INTO aviev_skip_queue (mal_id, kind, dub, episode, night, reason, created_at)"
            " VALUES (%s, %s, %s, %s, %s, %s, %s) ON DUPLICATE KEY UPDATE night = LEAST(night, VALUES(night))",
            [(*group, n, int(night), reason, now) for n, night, reason in wanted])
        conn.commit()
        return max(cur.rowcount, 0)


def add_new(now: datetime, titles: frozenset[int] | None) -> int:
    """Новые серии тайтлов из «Смотрю» — ночью, группам с отпечатками, если номер больше последнего с отпечатками;
    titles — только эти тайтлы (None — все)."""
    only, ids = _titles(titles, "p.mal_id")
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(
            "INSERT IGNORE INTO aviev_skip_queue (mal_id, kind, dub, episode, night, reason, created_at)"
            " SELECT p.mal_id, p.kind, p.dub, GREATEST(n.episode, COALESCE(n.pending, 0)), 1, 'new', %s"
            " FROM (SELECT mal_id, kind, dub, MAX(episode) AS last FROM aviev_skip_prints GROUP BY mal_id, kind, dub)"
            " AS p JOIN aviev_episode_notices AS n ON n.mal_id = p.mal_id"
            f" WHERE GREATEST(n.episode, COALESCE(n.pending, 0)) > p.last{only}", (now, *ids))
        conn.commit()
        return max(cur.rowcount, 0)


def _titles(titles: frozenset[int] | None, column: str) -> tuple[str, tuple[int, ...]]:
    """Условие «только эти тайтлы»: (текст SQL, параметры); None — без условия, пустой набор — ни одного."""
    if titles is None:
        return "", ()
    ids = tuple(sorted(titles)) or (0,)
    return f" AND {column} IN ({', '.join(['%s'] * len(ids))})", ids


def take(now: datetime, kinds: tuple[str, ...], titles: frozenset[int] | None) -> list[Item]:
    """Серии одного тайтла, которые пора брать: днём — только дневные; виды плеера kinds; titles — только эти тайтлы
    (None — все). Первыми — дневные и старые."""
    if not kinds:
        return []
    only, ids = _titles(titles, "mal_id")
    where = (f"tries < %s AND (next_at IS NULL OR next_at <= %s) AND kind IN ({', '.join(['%s'] * len(kinds))})"
             + ("" if skip_traffic.is_night(now) else " AND night = 0") + only)
    params = (TRIES, now, *kinds, *ids)
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"SELECT mal_id FROM aviev_skip_queue WHERE {where} ORDER BY night, created_at LIMIT 1", params)
        first = cur.fetchone()
        if first is None:
            return []
        cur.execute(f"SELECT mal_id, kind, dub, episode, reason, tries FROM aviev_skip_queue WHERE {where}"
                    f" AND mal_id = %s ORDER BY night, created_at LIMIT {TITLE_ITEMS}", (*params, first[0]))
        return [Item(Group(int(m), k, d), int(n), r, int(t)) for m, k, d, n, r, t in cur.fetchall()]


def done(item: Item) -> None:
    """Серия сделана — из очереди."""
    with connect() as conn:
        conn.cursor().execute("DELETE FROM aviev_skip_queue WHERE mal_id = %s AND kind = %s AND dub = %s"
                              " AND episode = %s", (*item.group, item.episode))
        conn.commit()


def fail(item: Item, now: datetime, dead: bool = False) -> None:
    """Попытка не удалась: следующая — через RETRY; dead — серию не взять (нет её у источника, файл испорчен)."""
    with connect() as conn:
        conn.cursor().execute(
            "UPDATE aviev_skip_queue SET tries = %s, next_at = %s WHERE mal_id = %s AND kind = %s AND dub = %s"
            " AND episode = %s",
            (DEAD if dead else min(item.tries + 1, TRIES), now + RETRY, *item.group, item.episode))
        conn.commit()


def panel() -> dict[str, Any]:
    """Строка панели (core/admin/summary.py): выключатель, состояние задачи, серии и поправки зрителей в сторону
    среза (cut) с запуска, байты окна и месяца с пределами, серий в очереди, источники на паузе (до какого времени
    UTC или restart — до перезапуска). Таблиц нет или базы — без чисел: обзор панели от этого не падает."""
    now = utc_now()
    state = skip_traffic.status
    out: dict[str, Any] = {
        "switch": skip_switch.view(site_settings.state.settings.skip), "state": state["state"],
        "stopped": {kind: "restart" if until == datetime.max else until.isoformat(timespec="minutes") + "Z"
                    for kind, until in state["stopped"].items() if until > now},
        "done": state["done"], "dropped": state["dropped"], "failed": state["failed"], "cut": state["cut"],
        "window": {"part": skip_traffic.window(now)[1], "bytes": None,
                   "limit": skip_traffic.LIMITS[skip_traffic.window(now)[1]]},
        "month": {"bytes": None, "limit": skip_traffic.MONTH}, "queued": None,
    }
    try:
        out["window"]["bytes"], out["month"]["bytes"] = skip_traffic.spent(now)
        with connect() as conn:
            cur = conn.cursor()
            cur.execute("SELECT COUNT(*) FROM aviev_skip_queue WHERE tries < %s", (TRIES,))
            out["queued"] = int(cur.fetchone()[0])
    except Exception as exc:  # noqa: BLE001 — строка без чисел, обзор панели работает
        log.warning("skip: no numbers for the panel (%s)", type(exc).__name__)
    return out


def cleanup(now: datetime) -> int | None:
    """Уборка за сутки now: уже была (запись в aviev_task_runs за эту дату) — None; иначе — сколько строк ушло."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT started_at FROM aviev_task_runs WHERE name = %s", (CLEANUP,))
        row = cur.fetchone()
        if row and row[0] and row[0].date() == now.date():
            return None
        removed = 0
        for sql, params in (
                ("DELETE FROM aviev_skip_prints WHERE used_at < %s", (now - timedelta(days=KEEP_PRINTS),)),
                ("DELETE FROM aviev_skip_queue WHERE tries >= %s AND next_at < %s",
                 (TRIES, now - timedelta(days=KEEP_DEAD))),
                ("DELETE FROM aviev_skip_traffic WHERE day < %s", ((now - timedelta(days=KEEP_TRAFFIC)).date(),))):
            cur.execute(sql, params)
            removed += max(cur.rowcount, 0)
        conn.commit()
    image_upkeep.record_run(CLEANUP, now, removed)
    return removed
