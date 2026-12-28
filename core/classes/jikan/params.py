"""
Проверка запроса к встроенному каталогу MAL: только известные пути и фильтры, числа и даты в границах — до PHP и сети.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Зовёт core/classes/jikan/catalog.py (catalog, search_titles); 404 — неизвестный путь, 400 — параметр или фильтр.
"""
from __future__ import annotations

import re
from datetime import date

from fastapi import HTTPException


def _validate(path: str, params: dict) -> dict:
    """Путь и параметры запроса: только известные пути и фильтры, числа и даты в границах. Иначе 404 или 400 —
    до PHP и сети."""
    if not re.fullmatch(r"(?:anime(?:/[1-9]\d{0,7}(?:/(?:full|characters|recommendations|episodes))?)?|top/anime|genres/anime|random/anime|seasons/\d{4}/(?:winter|spring|summer|fall))", path):
        raise HTTPException(404, "Unknown catalog endpoint")
    allowed = {"page", "limit", "q", "genres", "type", "filter", "status", "order_by", "sort", "min_score", "start_date", "end_date", "start_to", "sfw", "_"}
    if params.keys() - allowed:
        raise HTTPException(400, "Unknown catalog parameter")
    p = {k: str(v) for k, v in params.items() if k != "_" and v is not None and str(v) != ""}
    try:
        for key, default, upper in (("page", 1, 1000), ("limit", 100 if path.endswith("/episodes") else 24, 100)):
            n = int(p.get(key, default))
            if not 1 <= n <= upper:
                raise ValueError(key)
            p[key] = n
        for key, values in {
            "type": {"tv", "movie", "ova", "ona", "special", "music"},
            "filter": {"tv", "movie", "ova", "ona", "special", "music", "bypopularity", "airing", "upcoming", "favorite"},
            "status": {"airing", "complete", "upcoming"},
            "order_by": {"popularity", "score", "title", "start_date", "episodes"},
            "sort": {"asc", "desc"}, "sfw": {"true", "false"},
        }.items():
            if key in p and p[key] not in values:
                raise ValueError(key)
        if "q" in p and not 3 <= len(p["q"]) <= 200:
            raise ValueError("q")
        if "genres" in p and not re.fullmatch(r"[1-9]\d{0,3}(?:,[1-9]\d{0,3}){0,19}", p["genres"]):
            raise ValueError("genres")
        if "min_score" in p and not 0 <= float(p["min_score"]) <= 10:
            raise ValueError("min_score")
        for key in ("start_date", "end_date", "start_to"):
            if key in p:
                date.fromisoformat(p[key])
        if p.get("start_date", "") > min(p.get("end_date", "9999-12-31"), p.get("start_to", "9999-12-31")):
            raise ValueError("dates")
    except (ValueError, TypeError):
        raise HTTPException(400, "Invalid catalog filter")
    return p
