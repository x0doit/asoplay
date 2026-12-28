"""
Разметка главной и разделов каталога (/top, /season, /trending, /movies) на сервере — как первая отрисовка страницы
(viewHome и renderHeroCarousel, viewCatalog и catalogHtml) с плитками из готовых ответов каталога.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запросы — те же, что у страницы (js/app/api.js, genres.js _catalogDefaults): ответ уже в кеше на диске — плитки
(core/modules/title_links.py), нет — заглушки, как ставит страница. Главная: скрытый h1, пустая карусель (как до ответа
AniList) и три подборки по 12; раздел: заголовок, «Фильтры» и 24 плитки, скрытая панель фильтров не рисуется. Сезон и
год — тем же правилом, что у страницы (api.js), по часам UTC+3. Страницы разделов ?page=N — с тем же пейджером, что у страницы
(core/modules/pager_markup.py). Страница узнаёт разметку по data-ssr и перенимает
плитки (js/app/cards.js serverTiles). Head — core/modules/page_heads.py.
"""
from __future__ import annotations

import asyncio
import html
from datetime import timedelta

from core.classes.clock import utc_now
from core.classes.jikan import catalog as jikan_catalog
from core.modules import pager_markup, title_links

esc = html.escape
_SEASON_RU = {"winter": "зима", "spring": "весна", "summer": "лето", "fall": "осень"}
TITLES = {"top": "Лучшие аниме", "trending": "Сейчас смотрят", "movies": "Фильмы"}  # CATALOG_TITLES страницы
_CAROUSEL = (
    '<section class="ed-panel hero-carousel" id="avHero" role="region" aria-roledescription="карусель" '
    'aria-label="Аниме в тренде">\n<div class="hero-slides" id="avHeroSlides"></div>\n'
    '<div class="hero-footer" hidden>\n'
    '<a class="ed-btn ed-btn--primary hero-watch"><i class="fas fa-play" aria-hidden="true"></i>Смотреть</a>\n'
    '<div class="hero-ctrl">\n<span class="hero-counter" role="status" aria-live="off"><b>1</b> из <span '
    'class="hero-total"></span></span>\n<button type="button" class="ed-iconbtn ed-iconbtn--tonal hero-nav prev" '
    'aria-label="Предыдущее аниме" title="Предыдущее аниме"><i class="fas fa-chevron-left" aria-hidden="true"></i>'
    '</button>\n<button type="button" class="ed-iconbtn ed-iconbtn--tonal hero-nav next" aria-label="Следующее аниме" '
    'title="Следующее аниме"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>\n</div>\n</div>\n'
    '</section>'
)


def season_now() -> tuple[int, str]:
    """Год и сезон, как у страницы (api.js season, year): месяцы 1–3 — зима, 4–6 — весна, 7–9 — лето, иначе осень;
    по часам UTC+3."""
    now = utc_now() + timedelta(hours=3)
    m = now.month
    return now.year, "winter" if m <= 3 else "spring" if m <= 6 else "summer" if m <= 9 else "fall"


def section_title(kind: str) -> str:
    """Заголовок раздела, как у страницы (catalog.js): сезон — «Сезон: осень 2026», иначе CATALOG_TITLES."""
    if kind == "season":
        year, season = season_now()
        return f"Сезон: {_SEASON_RU[season]} {year}"
    return TITLES[kind]


def _requests(limit: int, page: int = 1) -> dict[str, tuple[str, dict[str, str]]]:
    """Запросы разделов — как у страницы (loadCatalogPage, _catalogDefaults): путь и параметры."""
    year, season = season_now()
    base, number = {"sfw": "true", "limit": str(limit)}, str(page)
    return {
        "top": ("anime", {**base, "order_by": "score", "sort": "desc", "min_score": "7", "page": number}),
        "season": (f"seasons/{year}/{season}", {**base, "page": number}),
        "trending": ("anime", {**base, "order_by": "popularity", "status": "airing", "min_score": "6.5", "page": number}),
        "movies": ("anime", {**base, "type": "movie", "order_by": "popularity", "min_score": "6.5", "page": number}),
    }


def _grid(classes: str, grid_id: str, tiles: str, empty: int) -> str:
    """Сетка: плитки сервера или, без них, empty заглушек с aria-busy, как ставит страница."""
    if tiles:
        return f'<div class="{classes}" id="{grid_id}" data-ssr-tiles>{tiles}</div>'
    return f'<div class="{classes}" id="{grid_id}" aria-busy="true">{title_links.skeletons(empty)}</div>'


async def home() -> str:
    """Главная, как viewHome: скрытый h1, пустая карусель и подборки «Топ по популярности», «Текущий сезон» и «Сейчас
    смотрят» — плитки из готовых ответов (api.top, api.season, api.trending по 18), по 12."""
    year, season = season_now()
    asks = [("topGrid", "Топ по популярности", "/top", "Весь топ", "top/anime",
             {"limit": "18", "filter": "bypopularity"}),
            ("seasonGrid", "Текущий сезон", "/season", "Весь сезон", f"seasons/{year}/{season}",
             {"limit": "18", "sfw": "true"}),
            ("trendGrid", "Сейчас смотрят", "/trending", "Все онгоинги", "anime",
             {"sfw": "true", "limit": "18", "status": "airing", "order_by": "popularity"})]
    tiles = await asyncio.gather(*(title_links.catalog_tiles(path, params, 12) for *_, path, params in asks))
    sections = "".join(
        f'<section class="ed-panel home-section" aria-labelledby="{grid_id}Title">\n<div class="ed-panel__head">\n'
        f'<h2 class="section-head__title" id="{grid_id}Title">{esc(title)}</h2>\n'
        f'<a class="section-head__link" href="{href}">{esc(label)}</a>\n</div>\n<div class="ed-panel__body">\n'
        f'{_grid("ed-grid av-grid home-grid", grid_id, grid_tiles, 12)}\n</div>\n</section>\n'
        for (grid_id, title, href, label, *_), grid_tiles in zip(asks, tiles))
    return ('<div class="page-stack home" data-ssr="home">\n<h1 class="visually-hidden">AsoPlay — аниме онлайн</h1>\n'
            f'<div id="avCarousel">{_CAROUSEL}</div>\n{sections}</div>')


async def section(kind: str, page: int = 1) -> str:
    """Раздел kind (top, season, trending, movies), как viewCatalog без фильтров: заголовок, «Фильтры» и сетка — 24
    плитки из готового ответа (отбор renderGrid с видом раздела) или заглушки, с пейджером по тому же ответу. page —
    страница раздела (адрес ?page=N)."""
    path, params = _requests(24, page)[kind]
    title = esc(section_title(kind))
    tiles = await title_links.catalog_tiles(path, params, 24, kind)
    answer = await jikan_catalog.ready(path, params) if tiles else None
    last = ((answer or {}).get("pagination") or {}).get("last_visible_page") or 1
    key = f"catalog:{kind}" + (f":{page}" if page > 1 else "")
    return (f'<div class="page-stack catalog" data-ssr="{key}">\n<div class="page-head">\n'
            f'<h1 class="page-head__title" title="{title}">{title}</h1>\n<div class="page-head__actions">\n'
            '<button type="button" class="ed-btn ed-btn--secondary" id="filterToggle" aria-expanded="false" '
            'aria-controls="catalogFilter">\n<i class="fas fa-sliders" aria-hidden="true"></i>Фильтры<span '
            'class="ed-badge" id="filterCount" hidden></span>\n</button>\n</div>\n</div>\n'
            '<section class="ed-panel catalog-results" aria-label="Результаты">\n<div class="ed-panel__body">\n'
            '<p class="cf-note" id="catalogNote" hidden></p>\n'
            f'{_grid("ed-grid av-grid catalog-grid", "g", tiles, 24)}\n'
            '<p class="cf-note" id="catalogMore" hidden></p>\n'
            f'<nav class="pager" id="pager" aria-label="Страницы каталога">{pager_markup.pager(kind, page, last)}</nav>'
            '\n</div>\n</section>\n</div>')
