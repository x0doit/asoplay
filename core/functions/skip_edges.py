"""
Пропуск опенинга, свой поиск по звуку: пересчёт краёв группы около серии — без сети.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

У серии N появились отпечатки — края N−REACH…N+REACH её группы считаются заново (у них прибавился сосед): отпечатки
N−NEAR…N+NEAR всех групп тайтла → core/functions/skip/edges.py (соседи, образец, TSAFE, запас) → aviev_skip_times.
Образец — по тем же сериям всех групп тайтла: объём и время пересчёта не растут с длиной сериала. Записываются края
только этой группы. Синхронно: разбор и сравнение идут в потоке (asyncio.to_thread), не в цикле событий.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any

from core.functions import skip_store
from core.functions.skip import edges
from core.functions.skip.neighbours import Found
from core.functions.skip_store import Group, Saved

REACH = 2  # края пересчитываются у N−REACH…N+REACH
NEAR = 4   # по отпечаткам N−NEAR…N+NEAR: у каждой из них — все её соседи


def recompute(group: Group, episode: int, firsts: dict[tuple[str, str], int], now: datetime) -> Saved:
    """Края серий episode−REACH…episode+REACH группы group заново. firsts — номер первой серии каждой группы тайтла
    по списку источника ((вид, озвучка) → номер; нет — правило первой серии не действует). Ответ — номера серий, у
    которых край зрителю поменялся, и из них — со снятым краем админа (skip_store.Saved)."""
    near = skip_store.prints_near(group.mal_id, max(1, episode - NEAR), episode + NEAR, now)
    mine = (group.kind, group.dub)
    own = near.get(mine, {})
    if not own:
        return Saved([], [])
    found = edges.title_found({key: (episodes, firsts.get(key, 0)) for key, episodes in near.items()})
    out: dict[int, tuple[edges.Edges, int, dict[str, Any]]] = {}
    for n in range(episode - REACH, episode + REACH + 1):
        if n in own and (mine, n) in found:
            duration = own[n].duration
            out[n] = (edges.viewer(found[(mine, n)], duration), round(duration * 10), _details(found[(mine, n)]))
    return skip_store.save_times(group, out, now)


def _details(found: dict[str, Found | None]) -> dict[str, Any]:
    """Края до запаса для разбора: [начало, конец, голосов соседей, обрезан] или None."""
    return {key: [round(f.start, 1), round(f.end, 1), f.votes, int(f.clipped)] if f else None
            for key, f in found.items()}
