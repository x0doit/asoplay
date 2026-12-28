"""
Плитки тайтлов в разметке сервера: плитка — как makeCard страницы, отбор сетки — как renderGrid, русские названия и
«Похожее» тайтла.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Главная, разделы каталога и «Похожее» тайтла рисуются из готового ответа каталога — того же, что получит страница,
только из кеша на диске, до 7 дней (jikan_catalog.ready). Страница потом перенимает плитки: карточка с тем же mal_id
остаётся (placeCards, js/app/cards.js). Русские названия и обложки вместо пустых — как дорисовал бы enrichWithShiki:
из готового ответа /shiki/batch по тем же id, что спросит страница (ключ кеша тот же); нет его — русские названия из
кеша страниц; нет и там — название Jikan. «Похожее» без готовых рекомендаций MAL — выборка из кеша страниц: хотя бы
один общий жанр, больше общих жанров, выше оценка, меньше mal_id. Ничего готового — пусто: страница ставит заглушки.
"""
from __future__ import annotations

import asyncio
import html
import json
import logging
import time
from typing import Any

from core.classes import http_cache
from core.classes.db import connect
from core.classes.http_cache import SHIKI_ORIGIN
from core.classes.jikan import catalog as jikan_catalog
from core.functions import page_rules, site_settings
from core.functions.title_text import KINDS, STATUSES

log = logging.getLogger("asoplay.title_links")
esc = html.escape
NAMES_TTL = 86400 * 7  # готовый ответ /shiki/batch — по тому же правилу, что ответ каталога: до 7 дней
SIMILAR = 12
INDEX_TTL = 600.0  # записи кеша страниц для выборки «Похожего» перечитываются не чаще
_index: tuple[float, list[tuple[int, str, str, str, float, frozenset[str]]]] | None = None


def skeletons(n: int) -> str:
    """Заглушки n карточек (renderSkeletons страницы); контейнеру — aria-busy."""
    return ('<div class="ed-tile tile-skeleton" aria-hidden="true"><span class="ed-tile__media"></span>'
            '<span class="skeleton-line"></span><span class="skeleton-line is-short"></span></div>') * n


def tile(item: dict[str, Any], ru: dict[str, Any] | None = None) -> str:
    """Плитка тайтла item (ответ Jikan), как makeCard и posterTile страницы, с тем, что дорисовал бы enrichWithShiki:
    ru — ответ /shiki/batch о тайтле (русское название, обложка вместо пустой) или {"russian": …} из кеша страниц."""
    ru = ru or {}
    jpg = (item.get("images") or {}).get("jpg") or {}
    poster = jpg.get("large_image_url") or jpg.get("image_url") or item.get("cover") or ""
    src = page_rules.img_url(poster)
    image = ru.get("image") if isinstance(ru.get("image"), dict) else {}
    path = image.get("preview") or image.get("original") or image.get("x96") or ""
    if not src and path:
        src = page_rules.img_url(path if path.startswith("http") else SHIKI_ORIGIN + path)
    title = ru.get("russian") or item.get("title_english") or item.get("title") or "Без названия"
    status = STATUSES.get(item.get("status") or "", item.get("status") or "")
    year = item.get("year") or (((item.get("aired") or {}).get("prop") or {}).get("from") or {}).get("year")
    meta = ", ".join([*([KINDS.get(item["type"], item["type"])] if item.get("type") else []),
                      *([f'{page_rules.js_num(item["episodes"])} эп.'] if item.get("episodes") else []),
                      *([page_rules.js_num(year)] if year else [])])
    mal = esc(page_rules.js_num(item["mal_id"]))
    score = (f'<span class="tile-score"><i class="fas fa-star" aria-hidden="true"></i>'
             f'{esc(page_rules.js_num(item["score"]))}</span>') if item.get("score") else ""
    flag = f'<span class="tile-flag">{esc(status)}</span>' if status in ("Онгоинг", "Анонс") else ""
    return (f'<a class="ed-tile av-card" href="/anime/{mal}/" data-mal="{mal}">\n'
            '<span class="ed-tile__media av-card-img">\n<i class="fas fa-film" aria-hidden="true"></i>\n'
            f'<img src="{esc(src)}" loading="lazy" alt="{esc(title)}"\n'
            'onerror="this.dataset.broken=\'1\';this.removeAttribute(\'src\');" />\n'
            f'{score}\n{flag}\n</span>\n'
            f'<span class="ed-tile__title av-card-title" title="{esc(title)}">{esc(title)}</span>\n'
            + (f'<span class="ed-tile__meta av-card-meta">{esc(meta)}</span>\n' if meta else "")
            + '</a>')


def grid(rows: Any, limit: int, ctx: str = "") -> list[dict[str, Any]]:
    """Тайтлы сетки, как renderGrid: настоящие (page_rules.real_anime), с mal_id, не скрытые в панели, без повторов по
    mal_id и по названиям Jikan, первые limit."""
    seen: set[Any] = set()
    unique = []
    for item in rows if isinstance(rows, list) else []:
        if not isinstance(item, dict) or not page_rules.real_anime(item, ctx):
            continue
        mal_id = item.get("mal_id")
        if not mal_id or site_settings.hidden(mal_id) or mal_id in seen:
            continue
        seen.add(mal_id)
        unique.append(item)
    return page_rules.drop_title_repeats(unique)[:limit]


def _cached_ru(ids: list[int]) -> dict[int, dict[str, Any]]:
    """Русские названия тайтлов ids из кеша страниц."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(f"SELECT mal_id, title_ru FROM aviev_title_pages WHERE mal_id IN ({', '.join(['%s'] * len(ids))})",
                    tuple(ids))
        return {int(mal_id): {"russian": ru} for mal_id, ru in cur.fetchall() if ru}


async def names(ids: list[int]) -> dict[int, dict[str, Any]]:
    """Русские названия и обложки Shikimori для плиток ids: готовый ответ /shiki/batch по тем же id, что спросит
    страница (первые 50, тот же ключ кеша); нет его — русские названия из кеша страниц."""
    wanted = [str(i) for i in ids if i][:50]
    if not wanted:
        return {}
    key = http_cache.cache_key("GET", f"{SHIKI_ORIGIN}/api/animes", {"ids": ",".join(sorted(wanted)), "limit": 50})
    kept = await http_cache.cache_read(key, NAMES_TTL)
    if kept and kept[2] == 200:
        try:
            items = json.loads(kept[0].decode("utf-8")) or []
            return {int(x["id"]): {"russian": x.get("russian"), "image": x.get("image") or {}}
                    for x in items if isinstance(x, dict) and "id" in x}
        except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError):
            pass
    return await asyncio.to_thread(_cached_ru, [int(i) for i in wanted])


async def catalog_tiles(path: str, params: dict[str, Any], limit: int, ctx: str = "") -> str:
    """Плитки сетки из готового ответа каталога (path и params — как у запроса страницы), отбор renderGrid, первые
    limit; ответа или плиток нет, сбой — пусто."""
    try:
        answer = await jikan_catalog.ready(path, params)
        rows = grid(answer.get("data") if answer else None, limit, ctx)
        ru = await names([row["mal_id"] for row in rows]) if rows else {}
        return "".join(tile(row, ru.get(row["mal_id"])) for row in rows)
    except Exception as exc:  # noqa: BLE001 — без плиток страница та же, что раньше: заглушки
        log.info("No server tiles for %s: %s", path, type(exc).__name__)
        return ""


def _live_index() -> list[tuple[int, str, str, str, float, frozenset[str]]]:
    """Записи кеша страниц (live) для выборки «Похожего»: id, русское и английское названия, постер, оценка, жанры;
    перечитываются не чаще раза в INDEX_TTL секунд."""
    global _index
    now = time.monotonic()
    if _index is not None and now - _index[0] < INDEX_TTL:
        return _index[1]
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT mal_id, title_ru, title_en, poster_url, score, genres_json FROM aviev_title_pages "
                    "WHERE publish_state = 'live'")
        rows = cur.fetchall()
    index = []
    for mal_id, ru, en, poster, score, genres_json in rows:
        try:
            genres = json.loads(genres_json or "[]")
        except (TypeError, json.JSONDecodeError):
            genres = []
        names_ = frozenset(g for g in genres if isinstance(g, str)) if isinstance(genres, list) else frozenset()
        index.append((int(mal_id), ru or "", en or "", poster or "", float(score or 0), names_))
    _index = (now, index)
    return index


def _by_genre(info: dict[str, Any]) -> list[tuple[int, str, str, str, float, frozenset[str]]]:
    """Выборка «Похожего» из кеша страниц: live, не скрытые (18+ остаются), хотя бы один общий жанр, сам тайтл не
    входит; больше общих жанров, выше оценка, меньше mal_id; SIMILAR записей."""
    mine = frozenset(g for g in info.get("genres") or [] if isinstance(g, str))
    if not mine:
        return []
    own = int(info["mal_id"])
    found = [row for row in _live_index() if row[0] != own and row[5] & mine and not site_settings.hidden(row[0])]
    found.sort(key=lambda row: (-len(row[5] & mine), -row[4], row[0]))
    return found[:SIMILAR]


async def similar(info: dict[str, Any]) -> str:
    """Плитки «Похожего» тайтла: готовые рекомендации MAL — как renderRecommendations (без скрытых, первые 12, постер и
    название); их нет или пусто — выборка по жанрам (_by_genre); нет и её или сбой — пусто."""
    try:
        recs = await jikan_catalog.ready(f"anime/{int(info['mal_id'])}/recommendations")
        shown = [r for r in (recs or {}).get("data") or []
                 if isinstance(r, dict) and not site_settings.hidden((r.get("entry") or {}).get("mal_id"))]
        items = []
        for entry in (r.get("entry") for r in shown[:SIMILAR]):
            if isinstance(entry, dict) and entry.get("mal_id"):
                jpg = (entry.get("images") or {}).get("jpg") or {}
                poster = jpg.get("large_image_url") or jpg.get("image_url")
                items.append({"mal_id": entry["mal_id"], "title": entry.get("title"),
                              "images": {"jpg": {"large_image_url": poster}}})
        if items:
            ru = await names([item["mal_id"] for item in items])
            return "".join(tile(item, ru.get(item["mal_id"])) for item in items)
        rows = await asyncio.to_thread(_by_genre, info)
        return "".join(tile({"mal_id": row[0], "title": row[2], "images": {"jpg": {"large_image_url": row[3]}}},
                            {"russian": row[1]}) for row in rows)
    except Exception as exc:  # noqa: BLE001 — без плиток «Похожее» то же, что раньше: строка загрузки
        log.info("No similar tiles for %s: %s", info.get("mal_id"), type(exc).__name__)
        return ""
