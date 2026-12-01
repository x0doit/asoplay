"""
Что наполнять заранее: тайтлы без отметки «наполнен» и адреса картинок тайтла — те же, что берёт страница тайтла
(design/EDDAS/js/app/).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Постер — poster_url страницы тайтла (images.jpg.large_image_url каталога), баннер — bannerImage AniList, персонажи —
первые CHARACTERS из встроенного каталога (character.images.jpg.image_url). Тайтлы — из aviev_title_pages, кроме
скрытых по жалобе (aviev_title_flags.hidden): без отметки в aviev_image_titles или с отметкой другого постера
(сменился) — записанные парсером после отметки опроса (changed) и все по порядку mal_id (missing, ночью). Отметку
ставит наполнение (mark), когда тайтл готов целиком; уборка её не трогает. Баннеры — пачкой до BATCH тайтлов одним
запросом к AniList через кеш на сутки. Источник не ответил — SourceDown: «нет баннера» и «нет персонажей» — это ответ,
а сбой — нет. Функции с базой блокирующие: из цикла событий — через asyncio.to_thread.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime

from core.classes import http_cache
from core.classes.clock import utc_now
from core.classes.db import connect
from core.classes.jikan import catalog as jikan_catalog

log = logging.getLogger("asoplay.images")

CHARACTERS = 12
BATCH = 50
_VISIBLE = "NOT EXISTS (SELECT 1 FROM aviev_title_flags f WHERE f.mal_id = p.mal_id AND f.hidden = 1)"
_FILLED = "EXISTS (SELECT 1 FROM aviev_image_titles t WHERE t.mal_id = p.mal_id AND t.poster_url = p.poster_url)"
_TODO = f"p.poster_url <> '' AND {_VISIBLE} AND NOT {_FILLED}"
_BANNERS = "query($ids:[Int]){Page(perPage:50){media(idMal_in:$ids,type:ANIME){idMal bannerImage}}}"


class SourceDown(Exception):
    """Источник не ответил: refused — отказ (403, 429), иначе сбой сети или ответа."""

    def __init__(self, source: str, *, refused: bool = False):
        """source — каталог или AniList, refused — отказ, а не сбой."""
        super().__init__(source)
        self.refused = refused


def changed(since: datetime, limit: int = 200) -> list[tuple[int, str, datetime]]:
    """Тайтлы, записанные после since, которые ждут наполнения: (mal_id, адрес постера, когда записан)."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"SELECT p.mal_id, p.poster_url, p.cached_at FROM aviev_title_pages p WHERE p.cached_at > %s"
                    f" AND {_TODO} ORDER BY p.cached_at LIMIT %s", (since, limit))
        return [(int(m), str(url), at) for m, url, at in cur.fetchall()]


def missing(after: int, limit: int = BATCH) -> list[tuple[int, str]]:
    """Тайтлы, которые ждут наполнения, по порядку mal_id после after: (mal_id, адрес постера)."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"SELECT p.mal_id, p.poster_url FROM aviev_title_pages p WHERE p.mal_id > %s AND {_TODO}"
                    " ORDER BY p.mal_id LIMIT %s", (after, limit))
        return [(int(m), str(url)) for m, url in cur.fetchall()]


def mark(mal_id: int, poster_url: str) -> None:
    """Тайтл наполнен целиком с этим постером."""
    with connect() as conn:
        conn.cursor().execute(
            "INSERT INTO aviev_image_titles (mal_id, poster_url, filled_at) VALUES (%s, %s, %s) ON DUPLICATE KEY"
            " UPDATE poster_url = VALUES(poster_url), filled_at = VALUES(filled_at)", (mal_id, poster_url[:500],
                                                                                         utc_now()))
        conn.commit()


def progress() -> dict[str, int]:
    """Сколько тайтлов (без скрытых) наполнено с их нынешним постером — из всех, у кого есть постер."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"SELECT COUNT(*), COALESCE(SUM({_FILLED}), 0) FROM aviev_title_pages p"
                    f" WHERE p.poster_url <> '' AND {_VISIBLE}")
        total, done = cur.fetchone()
    return {"done": int(done), "total": int(total)}


async def banners(mal_ids: list[int]) -> dict[int, str]:
    """Баннеры AniList одним запросом (до BATCH): mal_id → адрес, "" — баннера нет (и когда AniList тайтла не знает).
    Не ответил — SourceDown."""
    try:
        content, _, status = await http_cache.cached_fetch(
            "POST", "https://graphql.anilist.co", json_body={"query": _BANNERS, "variables": {"ids": mal_ids[:BATCH]}},
            ttl=86400)
    except Exception as exc:  # noqa: BLE001 — сеть или бюджет запроса
        raise SourceDown("anilist") from exc
    if status != 200:
        raise SourceDown("anilist", refused=status in (403, 429))
    try:
        media = ((json.loads(content).get("data") or {}).get("Page") or {}).get("media") or []
    except (ValueError, AttributeError) as exc:
        raise SourceDown("anilist") from exc
    found = {int(m["idMal"]): str(m.get("bannerImage") or "") for m in media if isinstance(m, dict) and m.get("idMal")}
    return {mal_id: found.get(mal_id, "") for mal_id in mal_ids[:BATCH]}


async def characters(mal_id: int) -> list[str]:
    """Картинки первых CHARACTERS персонажей тайтла, как на его странице; у тайтла их нет (404) или их страница больше
    предела каталога (One Piece: HTML за 10 МБ — так каждую ночь) — []. Каталог не ответил — SourceDown."""
    try:
        content, _, status = await jikan_catalog.fetch(f"anime/{mal_id}/characters", timeout=20)
    except Exception as exc:  # noqa: BLE001 — срок запроса (504) или сбой каталога
        if getattr(exc, "detail", "") == jikan_catalog.TOO_LARGE:
            log.info("Characters of %s are over the catalog's size limit: the title goes without them", mal_id)
            return []
        raise SourceDown("catalog", refused=getattr(exc, "status_code", 0) in (403, 429)) from exc
    if status == 404:
        return []
    if status != 200:
        raise SourceDown("catalog", refused=status in (403, 429))
    try:
        items = json.loads(content).get("data") or []
    except (ValueError, AttributeError) as exc:
        raise SourceDown("catalog") from exc
    urls = [(((item.get("character") or {}).get("images") or {}).get("jpg") or {}).get("image_url")
            for item in items[:CHARACTERS] if isinstance(item, dict)]
    return [str(url) for url in urls if url]
