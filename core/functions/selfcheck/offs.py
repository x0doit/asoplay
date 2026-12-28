"""
Самопроверка (П18): что выключил автомат сам — виды плеера и источники в off_auto.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Пишет круг проб (loop.py) после каждой смены состояния и при старте — из строки selfcheck. Читает site_settings в
обработчиках запросов (player_off, source_order, players_view) и применяет только в act (features.selfcheck):
в наблюдении сайт выключенного автоматом не видит. Снимок неизменяемый и подменяется целиком.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class Offs:
    """Выключенное автоматом: имена видов плеера и источников."""

    players: frozenset[str] = frozenset()
    sources: frozenset[str] = frozenset()


current = Offs()


def set_offs(players: Iterable[str], sources: Iterable[str]) -> bool:
    """Новый снимок выключенного; True — он не тот, что был."""
    global current
    fresh = Offs(frozenset(players), frozenset(sources))
    moved, current = fresh != current, fresh
    return moved
