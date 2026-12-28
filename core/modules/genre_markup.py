"""
Страница жанра /genre/{id}/{имя} на сервере: head и разметка, как первая отрисовка страницы (viewGenre, js/app/
pager.js), с плитками из готового ответа каталога.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Жанры и их номера — из готового ответа genres/anime, тайтлы — из готового ответа тем же запросом, что у страницы
(api.byGenre): только кеш на диске, в сеть ничего не уходит. Нет списка жанров или номера в нём — общая оболочка, как
раньше; имя в адресе не то — 301 на /genre/{id}/{имя}; тайтлов в кеше нет — заглушки. «Хентай» и «Эротика» — с меткой
rating=adult.
"""
from __future__ import annotations

import html
import re

from fastapi.responses import HTMLResponse, RedirectResponse

from core.classes.jikan import catalog as jikan_catalog
from core.config.config import AUTHOR_NAME, SITE_NAME, SITE_URL
from core.functions.title_text import GENRES
from core.modules import title_links, title_render

esc = html.escape
ADULT = frozenset({12, 49})  # «Хентай» и «Эротика» в MAL


def slug(name: str) -> str:
    """Имя жанра в адресе (как genreSlug страницы): строчными, всё прочее — дефисами."""
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


async def genres() -> dict[int, str]:
    """Жанры MAL, у которых есть тайтлы: номер → английское имя, из готового ответа; его нет — пусто."""
    answer = await jikan_catalog.ready("genres/anime")
    return {int(g["mal_id"]): str(g["name"]) for g in (answer or {}).get("data") or []
            if isinstance(g, dict) and g.get("mal_id") and slug(str(g.get("name") or "")) and g.get("count") != 0}


def path(genre_id: int, name: str) -> str:
    """Адрес страницы жанра."""
    return f"/genre/{genre_id}/{slug(name)}"


def _generic(genre_id: int) -> HTMLResponse:
    """Общая оболочка; у «Хентая» и «Эротики» — с меткой 18+."""
    shell = title_render.render_generic()
    if genre_id in ADULT:
        body = shell.body.decode().replace("</head>", '<meta name="rating" content="adult">\n</head>', 1)
        shell = HTMLResponse(body, headers={"Cache-Control": "no-cache"})
    return shell


async def respond(genre_id: int, name: str, query: str) -> HTMLResponse | RedirectResponse:
    """HTML страницы жанра genre_id по адресу с именем name и строкой запроса query."""
    english = (await genres()).get(genre_id) if not query else None
    if english is None:
        return _generic(genre_id)
    if name != slug(english):
        return RedirectResponse(path(genre_id, english), status_code=301)
    russian = GENRES.get(english, english)
    tiles = await title_links.catalog_tiles(
        "anime", {"sfw": "false", "limit": "24", "genres": str(genre_id), "order_by": "popularity"}, 24)
    grid = (f'<div class="ed-grid av-grid catalog-grid" id="g" data-ssr-tiles>{tiles}</div>' if tiles else
            f'<div class="ed-grid av-grid catalog-grid" id="g" aria-busy="true">{title_links.skeletons(18)}</div>')
    outlet = (f'<div class="page-stack" data-ssr="genre:{genre_id}">\n'
              f'<div class="page-head"><h1 class="page-head__title">Жанр: {esc(russian)}</h1></div>\n'
              f'<section class="ed-panel catalog-results"><div class="ed-panel__body">{grid}</div></section>\n</div>')
    title = f"{russian} — смотреть аниме онлайн | {SITE_NAME}"
    canonical = SITE_URL + path(genre_id, english)
    shell = title_render.override_head(title_render.read_shell(), title=title,
                                       description=f"Аниме в жанре «{russian}» по популярности. Смотреть онлайн.")
    head_extra = (
        f'<meta name="author" content="{esc(AUTHOR_NAME)} (x0doit)">\n'
        f'<link rel="canonical" href="{esc(canonical)}">\n'
        + ('<meta name="rating" content="adult">\n' if genre_id in ADULT else "")
        + f'<meta property="og:type" content="website">\n'
        f'<meta property="og:site_name" content="{esc(SITE_NAME)}">\n'
        f'<meta property="og:title" content="{esc(title)}">\n'
        f'<meta property="og:url" content="{esc(canonical)}">\n'
    )
    shell = shell.replace("<!--av:head-extra-->", head_extra, 1)
    shell = shell.replace("<!--av:preload-->", "", 1)
    shell = shell.replace("<!--av:noscript-->", outlet, 1)
    return HTMLResponse(shell, headers={"Cache-Control": "no-cache"})
