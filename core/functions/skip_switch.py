"""
Пропуск опенинга, свой поиск по звуку: выключатель в решениях панели — выключен, только эти тайтлы или все.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Хранится настройкой skip (core/functions/site_settings.py, aviev_site_settings): {"mode": off | titles | all, "titles":
[mal_id, …]}. Пока панель не сохраняла — выключен. Выключен — очередь стоит, /src/skip отвечает «края нет»; разметка
Kodik в его кадре работает как всегда. Здесь — только разбор и правило: модуль ничего не импортирует, его берут и
настройки, и сам поиск.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

MODES = ("off", "titles", "all")
TITLES_MAX = 200  # тайтлов в «только эти»: для проверки на нескольких


@dataclass(frozen=True)
class Switch:
    """Выключатель: mode — off, titles или all; titles — номера MAL для titles."""
    mode: str = "off"
    titles: frozenset[int] = frozenset()


OFF = Switch()


def parse(raw: Any) -> Switch:
    """Настройка из базы или от панели → Switch; не тот вид, неизвестный режим — выключен. Номера — целые больше
    нуля, без bool, не больше TITLES_MAX."""
    if not isinstance(raw, dict) or raw.get("mode") not in MODES:
        return OFF
    titles = raw.get("titles") if isinstance(raw.get("titles"), list) else []
    ids = [t for t in titles if isinstance(t, int) and not isinstance(t, bool) and t > 0]
    return Switch(raw["mode"], frozenset(ids[:TITLES_MAX]))


def allows(switch: Switch, mal_id: int) -> bool:
    """Свой поиск идёт для тайтла: включён всем или этому тайтлу."""
    return switch.mode == "all" or (switch.mode == "titles" and mal_id in switch.titles)


def view(switch: Switch) -> dict[str, Any]:
    """Выключатель для панели и для записи в базу."""
    return {"mode": switch.mode, "titles": sorted(switch.titles)}
