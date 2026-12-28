"""
Снимок тайтла для каркаса страницы: то, чего нет в столбцах кеша страниц, — из того же ответа Jikan /full.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Каркас тайтла на сервере (core/modules/title_markup.py) повторяет первую отрисовку страницы (renderAnimeShell). Ей
нужны точная оценка и число голосов, длительность серии, возрастной рейтинг, ролик YouTube, темы, адрес MyAnimeList,
студии и связи для полосы сезонов. fetch_and_store (core/modules/title_cache.py) кладёт снимок в snapshot_json той же
записи, новых запросов к MAL нет; запись без снимка страница показывает, как раньше. Снимок уходит и в #av-preload:
сведения Jikan страница не получила — каркас из данных сервера тот же (_animeFromSSR, js/app/anime-view.js).
"""
from __future__ import annotations

import re
from typing import Any

from core.functions.page_rules import trim

# Связи для полосы сезонов — тот же отбор, что у страницы (anime-shell.js): вид связи и записи вида anime
_SEASON_RELATIONS = re.compile(r"Sequel|Prequel|Side story|Parent story|Alternative version|Summary", re.I)
_TRAILER = re.compile(r"[a-zA-Z0-9_-]{11}")


def trailer_id(trailer: Any) -> str:
    """id ролика YouTube, как getTrailerId страницы (js/app/trailer.js): 11 знаков из A–Z, a–z, 0–9, _ и -; иначе
    пусто."""
    value = trailer.get("youtube_id") if isinstance(trailer, dict) else None
    value = trim(str(value or ""))
    return value if _TRAILER.fullmatch(value) else ""


def _names(items: Any) -> list[str]:
    """Имена из списка Jikan вида [{"name": …}]: без пустых."""
    return [str(x["name"]) for x in items or [] if isinstance(x, dict) and x.get("name")]


def _relations(groups: Any) -> list[dict[str, Any]]:
    """Связи для полосы сезонов: записи вида anime из связей Sequel, Prequel, Side story, Parent story, Alternative
    version и Summary, по порядку MAL; id, имя и вид связи."""
    out = []
    for group in groups or []:
        if not isinstance(group, dict) or not _SEASON_RELATIONS.search(str(group.get("relation") or "")):
            continue
        for entry in group.get("entry") or []:
            if isinstance(entry, dict) and entry.get("type") == "anime" and isinstance(entry.get("mal_id"), int):
                out.append({"mal_id": entry["mal_id"], "name": str(entry.get("name") or ""),
                            "relation": str(group["relation"])})
    return out


def from_full(data: dict[str, Any]) -> dict[str, Any]:
    """Снимок из ответа Jikan /full (data): оценка и голоса, длительность, рейтинг, ролик, темы, адрес, студии и
    связи."""
    def number(key: str) -> int | float | None:
        """Число из ответа; иное (строка, true) — None."""
        value = data.get(key)
        return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None

    return {
        "score": number("score"),
        "scored_by": number("scored_by"),
        "duration": str(data.get("duration") or ""),
        "rating": str(data.get("rating") or ""),
        "trailer": trailer_id(data.get("trailer")),
        "themes": _names(data.get("themes")),
        "url": str(data.get("url") or ""),
        "studios": _names(data.get("studios")),
        "relations": _relations(data.get("relations")),
    }
