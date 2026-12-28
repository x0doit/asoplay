"""
Поиск по-русски в каталоге — строка поиска с кириллицей: MAL русских названий не знает, ищет Shikimori, а фильтры и
сортировка — как в ветке Jikan (маршрут /shiki/search в core/api/sections/catalog.py, фронтенд —
design/EDDAS/js/app/catalog.js).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Shikimori ищет широко и при search параметр order не соблюдает (порядок — по совпадению), а фильтрует сам: тип и
статус — таблицами MAL → Shikimori, годы — season «от_до» (по дате начала, как год в карточке; у нас — та же проверка
по aired_on), жанры — парами MAL → Shikimori; у новых тем MAL пары нет — ignored_genres. «Любой из» — не больше ANY_MAX
жанров с парой, по странице на жанр, остальные — тоже в ignored_genres (предел Shikimori — 90 запросов в минуту на весь
сервер: холодный поиск — не больше ANY_MAX + PAGES запросов); взятые — used_genres: строка под фильтром говорит, что
учтено и что нет. Иначе берётся до PAGES страниц по 50; кеш на час. Порядок:
- «По умолчанию» — порядок совпадения Shikimori, без отсечки;
- другая сортировка — сначала отсечка по смыслу (_relevant; не осталось ничего — первая страница по совпадению), потом
  порядок как у MAL в ветке Jikan: без «по возрастанию» — от большего к меньшему, название — от А до Я (русское, как на
  карточке); неизвестное (нет даты, оценки, числа серий) меньше любого; популярность — вторым запросом
  ids=…&order=popularity (без search Shikimori order соблюдает).
truncated — показано не всё: совпадений больше PAGES × 50 (при сортировке — если отсечка дошла до края выборки), отсечка
ничего не оставила, у yummy полная страница или выдача длиннее LAST_PAGE страниц.
Shikimori не ответил или на паузе после 429 (core/classes/http_cache.py) — запасной yummy (catalog_ru_yummy.py): тип,
статус и годы — по его полям, жанры не учтены; не ответил и он — 502.
Скрытые из панели тайтлы не находятся. Ответ — {data, pagination, used_genres, ignored_genres, truncated}, тайтлы —
в форме Shikimori.
"""
from __future__ import annotations

import json
import re
from typing import Any

from core.classes import http_cache
from core.classes.http_cache import SHIKI_HEADERS, SHIKI_ORIGIN
from core.functions import catalog_ru_yummy, site_settings

PAGE = 24
PAGES = 2
LAST_PAGE = 50  # дальше маршрут страниц не отдаёт (page ≤ 50)
ANY_MAX = 3  # «любой из»: набор (запрос) на жанр, не больше стольких
# Слова о виде и частях — в любой форме («фильма», «сезонов»): в русском названии их чаще нет («Наруто фильм» — фильмы
# франшизы), в отсечке не учитываются
SERVICE_ROOTS = ("фильм", "кино", "сезон", "сери", "част", "спешл", "спецвыпуск", "movie", "film", "season", "special")
SERVICE_WORDS = {"ова", "ova", "ona", "oad", "part", "parts"}
# После этих приставок основа слова запроса тоже засчитывается: «влюбилась», «возлюбленная», «полюбить»
PREFIXES = ("в", "во", "вз", "вс", "воз", "вос", "за", "из", "ис", "на", "не", "по", "пере", "при", "про", "раз", "рас")
# Тип и статус MAL → Shikimori (сверено 23.11.2026 по /api/animes: kind и status; MAL type=special — только «Special»)
TYPES = {"tv": "tv", "movie": "movie", "ova": "ova", "ona": "ona", "special": "special", "music": "music"}
STATUSES = {"airing": "ongoing", "complete": "released", "upcoming": "anons"}
# Жанры MAL → Shikimori. У этих 40 id совпадают (сверено 23.11.2026 по /api/genres: 32 — с тем же именем,
# 8 переименованы с тем же смыслом: Avant Garde = Dementia, Suspense = Thriller, Racing = Cars, Mythology = Demons,
# Detective = Police, Strategy Game = Game, Boys Love = Shounen Ai, Girls Love = Shoujo Ai); Erotica — 49 → 539 (сверено
# 28.12.2026 по /api/genres); у 37 других тем пары нет
GENRES = {**{mal: mal for mal in (*range(1, 16), *range(17, 33), *range(35, 44))}, 49: 539}
_KEYS = {
    "start_date": lambda x: x.get("aired_on") or "",
    "score": lambda x: _number(x.get("score")),
    "episodes": lambda x: _number(x.get("episodes")),
    "title": lambda x: (x.get("russian") or x.get("name") or "").casefold().replace("ё", "е"),
}


def _number(value: Any) -> float:
    """Число из ответа; нет или не число — 0, меньше любого известного."""
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


async def _shiki(params: dict[str, Any]) -> list[dict[str, Any]] | None:
    """Одна страница Shikimori /api/animes (кеш на час); не ответил или ответ не список — None."""
    try:
        content, _, status = await http_cache.cached_fetch("GET", f"{SHIKI_ORIGIN}/api/animes", params=params, ttl=3600,
                                                           timeout=3.5, headers=SHIKI_HEADERS)
        items = json.loads(content.decode("utf-8")) if status == 200 else None
    except Exception:  # noqa: BLE001 — сеть, срок, бюджет запроса или испорченный ответ: запасной путь
        return None
    return items if isinstance(items, list) else None


async def _hits(q: str, base: dict[str, Any], genre_sets: list[str | None],
                pages: int = PAGES) -> tuple[list[dict[str, Any]], bool] | None:
    """Совпадения по тексту с фильтрами Shikimori, до pages страниц на набор жанров («любой из» — набор на жанр,
    объединение по очереди мест). Второе — совпадений больше. None — Shikimori не ответил."""
    lists, truncated = [], False
    for genre in genre_sets:
        found: list[dict[str, Any]] = []
        for number in range(1, pages + 1):
            params = {**base, "search": q, "limit": 50, "page": number, **({"genre": genre} if genre else {})}
            items = await _shiki(params)
            if items is None:
                return None
            found += items
            if len(items) < 50:
                break
        else:
            truncated = True
        lists.append(found)
    merged, seen = [], set()
    for rank in range(max((len(found) for found in lists), default=0)):
        for found in lists:
            if rank < len(found) and found[rank].get("id") not in seen:
                seen.add(found[rank].get("id"))
                merged.append(found[rank])
    return merged, truncated


def _words(text: str) -> list[str]:
    """Слова строки строчными, ё = е."""
    return re.findall(r"[a-zа-яё0-9]+", text.lower().replace("ё", "е"))


def _relevant(items: list[dict[str, Any]], q: str) -> tuple[list[dict[str, Any]], bool]:
    """Отсечка по смыслу: каждое значимое слово запроса (от трёх букв, кроме служебных) своей основой — без трёх
    последних букв, не короче трёх — начинает слово русского названия сразу или после приставки из PREFIXES: «любовь» →
    «люб» — «любви», «влюбилась», а «Наруто» → «нар» — не «Инари», «танки» → «тан» — не «титанов». Не осталось ничего —
    первая страница по совпадению; второе — выдача этим урезана."""
    stems = [w[:max(3, len(w) - 3)] for w in _words(q)
             if len(w) > 2 and w not in SERVICE_WORDS and not w.startswith(SERVICE_ROOTS)]

    def fits(item: dict[str, Any]) -> bool:
        """Каждая основа начинает слово русского названия — сразу или после приставки."""
        title = _words(item.get("russian") or "")
        return all(any(w.startswith(s) or any(w.startswith(p + s) for p in PREFIXES) for w in title) for s in stems)
    kept = [x for x in items if fits(x)]
    return (kept, False) if kept else (items[:PAGE], len(items) > PAGE)


def _in_years(item: dict[str, Any], from_year: int | None, to_year: int | None) -> bool:
    """Год начала (aired_on, как в карточке) внутри границ; без даты — только если границ нет."""
    found = re.match(r"\d{4}", item.get("aired_on") or "")
    if not found:
        return from_year is None and to_year is None
    year = int(found.group())
    return (from_year is None or year >= from_year) and (to_year is None or year <= to_year)


async def _popular(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """По популярности Shikimori, от большей: ids=…&order=popularity (без search) — не больше PAGES × 50 первых, сколько
    отдадут PAGES страниц, остальные — следом по совпадению. Пусто — без запроса; не ответил — как было."""
    if not items:
        return items
    ids, order = ",".join(str(x.get("id")) for x in items[:PAGES * 50]), []
    for number in range(1, PAGES + 1):
        part = await _shiki({"ids": ids, "order": "popularity", "limit": 50, "page": number})
        if part is None:
            return items
        order += [x.get("id") for x in part]
        if len(part) < 50:
            break
    rank = {mal: place for place, mal in enumerate(order)}
    return sorted(items, key=lambda x: rank.get(x.get("id"), len(rank)))


async def search(q: str, page: int = 1, size: int = PAGE, *, kind: str = "", status: str = "",
                 from_year: int | None = None, to_year: int | None = None, genres: list[int] | tuple[int, ...] = (),
                 genres_all: bool = False, order: str = "", sort: str = "") -> dict[str, Any]:
    """Страница поиска по-русски с фильтрами и сортировкой каталога — см. выше."""
    genres = list(dict.fromkeys(genres))
    pairs = [GENRES[g] for g in genres if g in GENRES]
    pairs = pairs if genres_all else pairs[:ANY_MAX]  # «любой из» — запрос на жанр: не больше ANY_MAX
    used = [g for g in genres if GENRES.get(g) in pairs]
    ignored = [g for g in genres if g not in used]
    base = {"kind": TYPES.get(kind), "status": STATUSES.get(status),
            "season": f"{from_year or 1900}_{to_year or 2100}" if from_year or to_year else None}
    sets = [",".join(map(str, pairs))] if len(pairs) == 1 or (pairs and genres_all) else [str(g) for g in pairs]
    found = await _hits(q, {k: v for k, v in base.items() if v}, sets or [None], PAGES if len(sets) <= 1 else 1)
    shiki = found is not None
    if not shiki:  # Shikimori не ответил (или на паузе после 429) — запасной yummy: его поля, жанры не учтены
        reserve, full = await catalog_ru_yummy.find(q)
        found = ([x for x in reserve if (kind not in TYPES or x["kind"] == TYPES[kind])
                  and (status not in STATUSES or x["status"] == STATUSES[status])], full)
        used, ignored = [], list(genres)
    items = [x for x in found[0] if _in_years(x, from_year, to_year)]
    if site_settings.state.flags.hidden:
        items = site_settings.visible(items, "id")
    truncated = found[1]
    if order == "popularity" or order in _KEYS:
        kept, cut = _relevant(items, q)
        # Отсечка дошла до края выборки — дальше могут быть ещё; ничего не оставила — показана часть
        truncated = cut or (truncated and bool(items) and kept[-1] is items[-1])
        items = kept
        ascending = sort == "asc" or (order == "title" and sort != "desc")
        if order == "popularity":
            items = await _popular(items) if shiki else items  # Shikimori молчит — и популярность у него не спросить
            items = items[::-1] if ascending else items
        else:
            items = sorted(items, key=_KEYS[order], reverse=not ascending)
    pages = min(LAST_PAGE, max(1, -(-len(items) // size)))
    truncated = truncated or len(items) > LAST_PAGE * size  # за 50-й страницей пейджер не ведёт
    return {"data": items[(page - 1) * size:page * size], "used_genres": used, "ignored_genres": ignored,
            "truncated": truncated,
            "pagination": {"current_page": page, "has_next_page": page < pages, "last_visible_page": pages}}
