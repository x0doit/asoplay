"""
Head главной и разделов каталога (/top, /season, /trending, /movies) и их HTML: оболочка SPA с разметкой из
core/modules/catalog_markup.py. Тот же HTML (render) — у страниц сайта (core/modules/site_pages.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

У главной title и description прежние (design/EDDAS/index.html), добавляется canonical «/». У разделов — свои title
(«… | AsoPlay»), description и canonical; og:title и og:url — по ним. Картинки Open Graph у главной и разделов нет.
"""
from __future__ import annotations

import html

from fastapi.responses import HTMLResponse

from core.config.config import AUTHOR_NAME, SITE_NAME, SITE_URL
from core.modules import catalog_markup, title_render

esc = html.escape
_TEXTS = {
    "top": ("Лучшие аниме", "Аниме с высокой оценкой зрителей. Смотреть онлайн."),
    "season": (None, "Аниме текущего сезона. Смотреть онлайн."),
    "trending": ("Сейчас смотрят", "Онгоинги, которые смотрят сейчас. Смотреть онлайн."),
    "movies": ("Аниме-фильмы", "Полнометражные аниме. Смотреть онлайн."),
}


def head(kind: str, page: int = 1) -> tuple[str | None, str | None, str, str]:
    """title, description (None — прежние из оболочки), canonical и og:title страницы kind: home или раздел."""
    if kind == "home":
        return None, None, f"{SITE_URL}/", f"{SITE_NAME} — смотреть аниме онлайн"
    name, description = _TEXTS[kind]
    name = name or catalog_markup.section_title(kind)
    if page > 1:
        name, description = f"{name} — страница {page}", f"{description} Страница {page}."
    title = f"{name} | {SITE_NAME}"
    return title, description, f"{SITE_URL}/{kind}" + (f"?page={page}" if page > 1 else ""), title


def respond(kind: str, outlet: str, page: int = 1) -> HTMLResponse:
    """HTML главной или раздела kind: оболочка SPA, head страницы (head), разметка outlet на месте noscript."""
    title, description, canonical, og_title = head(kind, page)
    return render(outlet, title=title, description=description, canonical=canonical, og_title=og_title)


def render(outlet: str, *, title: str | None, description: str | None, canonical: str, og_title: str) -> HTMLResponse:
    """HTML страницы оболочки: title и description (None — прежние из оболочки), canonical, og и автор, разметка
    outlet на месте noscript. Им отвечают и страницы сайта (core/modules/site_pages.py)."""
    shell = title_render.override_head(title_render.read_shell(), title=title, description=description)
    head_extra = (
        f'<meta name="author" content="{esc(AUTHOR_NAME)} (x0doit)">\n'
        f'<link rel="canonical" href="{esc(canonical)}">\n'
        f'<meta property="og:type" content="website">\n'
        f'<meta property="og:site_name" content="{esc(SITE_NAME)}">\n'
        f'<meta property="og:title" content="{esc(og_title)}">\n'
        f'<meta property="og:url" content="{esc(canonical)}">\n'
    )
    shell = shell.replace("<!--av:head-extra-->", head_extra, 1)
    shell = shell.replace("<!--av:preload-->", "", 1)
    shell = shell.replace("<!--av:noscript-->", outlet, 1)
    # no-cache, как у всех страниц оболочки: адреса файлов темы несут версию, новый выпуск доходит сразу
    return HTMLResponse(shell, headers={"Cache-Control": "no-cache"})
