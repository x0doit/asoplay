"""
Запасной поиск по-русски — old.yummyani, когда Shikimori не ответил или стоит на паузе после 429 (поиск —
core/functions/catalog_ru.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Одна страница по 50 через кеш на диске (core/classes/http_cache.py, через модуль), тайтлы — в форме Shikimori и только
с id MAL: остальной поиск с ними работает так же. Не ответил и yummy — 502: страница покажет сбой поиска, а не
«ничего не найдено».
"""
from __future__ import annotations

import json
from typing import Any

from fastapi import HTTPException

from core.classes import http_cache

URL = "https://old.yummyani.me/api/search"
LIMIT = 50
STATUSES = {"released": "released", "ongoing": "ongoing", "announced": "anons"}


async def find(q: str) -> tuple[list[dict[str, Any]], bool]:
    """Тайтлы yummy по тексту в форме Shikimori; второе — страница полная (LIMIT), дальше могут быть ещё."""
    try:
        content, _, status = await http_cache.cached_fetch("GET", URL, params={"q": q, "limit": LIMIT, "offset": 0},
                                                           ttl=3600, timeout=3.5, headers={"User-Agent": "Mozilla/5.0"})
        items = json.loads(content).get("response") if status == 200 else None
    except Exception:  # noqa: BLE001 — запасной путь тоже не ответил
        items = None
    if not isinstance(items, list):
        raise HTTPException(502, "search providers unavailable")
    result = []
    for item in items:
        mal_id = str((item.get("remote_ids") or {}).get("myanimelist_id") or "")
        if not (mal_id.isascii() and mal_id.isdigit()) or int(mal_id) <= 0:
            continue
        poster = item.get("poster") or {}
        image = poster.get("big") or poster.get("medium") or ""
        result.append({
            "id": int(mal_id), "russian": item.get("title") or "",
            "name": next(iter(item.get("other_titles") or []), item.get("title") or ""),
            "image": {"original": "https:" + image if image.startswith("//") else image},
            "kind": (item.get("type") or {}).get("alias") or "",
            "status": STATUSES.get((item.get("anime_status") or {}).get("alias"), ""),
            "score": (item.get("rating") or {}).get("myanimelist_rating"),
            "aired_on": str(item["year"]) if item.get("year") else None,
            "episodes": (item.get("episodes") or {}).get("count"),
            "duration": round(item["duration"] / 60) if item.get("duration") else None,
        })
    return result, len(items) >= LIMIT
