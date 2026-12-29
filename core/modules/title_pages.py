"""
Страницы тайтлов по настоящим адресам (/anime/{id}-{slug}/) и маршруты оболочки SPA.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Для вошедшего человека сайт остаётся одностраничным приложением, но у каждого тайтла есть HTML по своему адресу
(core/modules/title_render.py): его читают поисковики и превью ссылок. Данные — из кеша страниц
(core/modules/title_cache.py), его заполняет только сервер из своего каталога: тайтла нет в кеше — загрузка при
заходе (заявленному краулеру — 503 и загрузка в фоне), запись устарела — страница из кеша, обновление в фоне. У
записи со снимком HTML — каркас первой отрисовки с плитками «Похожего» (core/modules/title_links.py). Адрес без slug
или с чужим slug ведёт 301 на канонический, строка запроса — как есть (ссылки на серию ?ep=N и ?ep=N&chat=0 её не
теряют); тайтл, скрытый панелью Anime Social, отдаётся с 451 и noindex. Чтение кеша страниц и рендер идут в потоке:
цикл событий не ждёт ни базу, ни сверку темы с диском. Карта сайта и robots.txt — core/modules/seo.py.

Маршруты оболочки SPA (главная, каталог, личные разделы) и постоянные переходы со старых адресов личных разделов
(/favorites, /watching, /history, /my/watching, /my/history) — register_shell_routes; core/static.py ставит их
последними, после всех API. Главная и разделы /top, /season, /trending, /movies без строки запроса — со своими head и
разметкой (core/modules/page_heads.py, catalog_markup.py), страницы сайта /about, /rules, /privacy, /copyright — тоже
(core/modules/site_pages.py). Все они отвечают и на HEAD (PAGE_METHODS): тот же ответ, тело снимает сервер.
"""
from __future__ import annotations

import asyncio
import re

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from core.config.config import SITE_NAME
from core.functions import crawlers, site_settings
from core.modules import catalog_markup, genre_markup, page_heads, site_pages, title_cache, title_links, title_render

router = APIRouter()
# Методы HTML-страниц: HEAD — тот же ответ без тела (его снимает сервер); им адрес проверяют роботы и сервисы ссылок
PAGE_METHODS = ["GET", "HEAD"]


def _unavailable() -> HTMLResponse:
    """Общая оболочка с 503: база или каталог недоступны; текст сбоя наружу не идёт."""
    shell = title_render.render_generic()
    shell.status_code = 503
    shell.headers["Retry-After"] = "30"
    shell.headers["X-Robots-Tag"] = "noindex"
    return shell


def _moved(target: str, request: Request) -> RedirectResponse:
    """Постоянный переход 301 на наш путь target; строка запроса — как есть (ссылки на серию, старые закладки)."""
    query = request.url.query
    return RedirectResponse(f"{target}?{query}" if query else target, status_code=301)


# ---------- public routes ----------
@router.api_route("/anime/{stub}/", methods=PAGE_METHODS, response_class=HTMLResponse)
@router.api_route("/anime/{stub}", methods=PAGE_METHODS, response_class=HTMLResponse)
async def canonical_title(stub: str, request: Request):
    """Страница тайтла /anime/{mal_id}-{slug}/. Нет в кеше — из каталога, а заявленному краулеру — общая оболочка с 503
    без сети и загрузка в фоне (title_cache.opened); база или каталог недоступны — общая оболочка с 503 (подробность —
    в журнале), нет в MAL — заглушка 404 (ответ «нет» помнится сутки, и краулеру тоже); запись устарела — из кеша, обновление в фоне; slug не тот — 301 на
    канонический адрес со строкой запроса; скрыт панелью — 451 и noindex."""
    m = re.match(r"^(\d{1,9})(?:-([a-z0-9-]+))?$", stub)
    if not m:
        raise HTTPException(404, "bad anime path")
    mal_id = int(m.group(1))
    incoming_slug = m.group(2) or ""

    try:
        info = await asyncio.to_thread(title_cache.load_cached, mal_id)
    except HTTPException:
        return await asyncio.to_thread(_unavailable)
    if info is not None and title_cache.stale(info):
        title_cache.refresh_later(mal_id)
    if info is None and title_cache.known_missing(mal_id):
        return await asyncio.to_thread(title_render.render_missing_title, mal_id, incoming_slug)
    if info is None and crawlers.crawler_name(request.headers.get("user-agent")):
        title_cache.opened(mal_id)  # краулер придёт снова (Retry-After), запись к тому времени будет
        return await asyncio.to_thread(_unavailable)
    if info is None:
        try:
            info = await title_cache.fetch_and_store(mal_id)
        except HTTPException:
            return await asyncio.to_thread(_unavailable)
        if info is None:
            # ID нет ни в кеше, ни в MAL (например, уже удалён или это невалидный
            # id типа 2). Отдаём HTML-оболочку SPA со статусом 404 + noindex,
            # чтобы:
            #  - пользователь при перезагрузке не получал сырой JSON detail;
            #  - SPA у себя показала человекочитаемый экран с подсказкой;
            #  - краулеры не индексировали несуществующий тайтл.
            return await asyncio.to_thread(title_render.render_missing_title, mal_id, incoming_slug)
        info = (await asyncio.to_thread(title_cache.load_cached, mal_id)) or info

    canonical_slug = info["slug"]
    if incoming_slug != canonical_slug:
        return _moved(title_cache.canonical_path(mal_id, canonical_slug), request)

    recs = await title_links.similar(info) if info.get("snapshot") else ""
    page = await asyncio.to_thread(title_render.render_title_page, info, recs)
    if site_settings.hidden(mal_id):
        # Скрыт из панели Anime Social по жалобе правообладателя: страница остаётся (SPA покажет, что видео
        # недоступно), но для поисковиков — 451 и noindex
        page.status_code = 451
        page.headers["X-Robots-Tag"] = "noindex"
        page.headers["Cache-Control"] = "no-cache"
    return page


# ---------- shell routes for the SPA ----------
def register_shell_routes(app) -> None:
    """Attach catch-all HTML routes for SPA-driven paths (home, catalog,
    personal sections). Must be called AFTER all API routers are attached —
    FastAPI dispatches by registration order, so /auth/*, /account/*, /search,
    /episodes… must already be bound to win over these shell responders."""

    @app.api_route("/", methods=PAGE_METHODS, response_class=HTMLResponse, include_in_schema=False)
    async def _home(request: Request):
        """Главная — оболочка SPA с разметкой главной; со строкой запроса — общая оболочка."""
        if request.url.query:
            return await asyncio.to_thread(title_render.render_generic)
        return await asyncio.to_thread(page_heads.respond, "home", await catalog_markup.home())

    for kind in ("top", "season", "trending", "movies"):
        _attach_section(app, kind)
    for path in ("/filter", "/random", "/login", "/search"):
        _attach_shell(app, path)
    site_pages.attach(app, PAGE_METHODS)  # /about, /rules, /privacy, /copyright

    @app.api_route("/catalog", methods=PAGE_METHODS, response_class=HTMLResponse, include_in_schema=False)
    def _catalog_shell():
        """Каталог и поиск — оболочка SPA со своим названием; в выдачу поисковиков не идёт, ссылки с неё — идут."""
        return title_render.render_generic(title=f"Каталог аниме | {SITE_NAME}",
                                           description="Поиск аниме по названию и жанрам.", robots="noindex, follow")

    @app.api_route("/genre/{genre_id}/{name:path}", methods=PAGE_METHODS, response_class=HTMLResponse,
                   include_in_schema=False)
    async def _genre(genre_id: int, name: str, request: Request):
        """Жанр каталога — оболочка SPA с его head и плитками (core/modules/genre_markup.py)."""
        return await genre_markup.respond(genre_id, name, request.url.query)

    # Старые закладки — до /my/{tail:path}: иначе /my/watching и /my/history забрала бы оболочка
    for old, new in OLD_PATHS:
        _attach_redirect(app, old, new)

    # /my/favorites, /my/continue, /my/settings …
    @app.api_route("/my/{tail:path}", methods=PAGE_METHODS, response_class=HTMLResponse, include_in_schema=False)
    def _personal_shell(tail: str):
        """Личные разделы (/my/…) — общая оболочка SPA."""
        return title_render.render_generic()


def _attach_section(app, kind: str) -> None:
    """Раздел каталога /kind и его страницы ?page=N: оболочка SPA с head и разметкой; с фильтрами и на странице без
    готовых плиток — общая."""
    @app.api_route(f"/{kind}", methods=PAGE_METHODS, response_class=HTMLResponse, include_in_schema=False)
    async def _section(request: Request):
        """Раздел каталога."""
        query = request.url.query
        found = re.fullmatch(r"page=([2-9]|[1-9]\d{1,2})", query)
        if query and not found:
            return await asyncio.to_thread(title_render.render_generic)
        page = int(found.group(1)) if found else 1
        outlet = await catalog_markup.section(kind, page)
        if page > 1 and "data-ssr-tiles" not in outlet:
            return await asyncio.to_thread(title_render.render_generic)
        return await asyncio.to_thread(page_heads.respond, kind, outlet, page)


def _attach_shell(app, path: str) -> None:
    """Общая оболочка SPA по адресу path."""
    @app.api_route(path, methods=PAGE_METHODS, response_class=HTMLResponse, include_in_schema=False)
    def _shell():
        """Общая оболочка SPA."""
        return title_render.render_generic()


# Старые адреса личных разделов → новые: так же ведёт и роутер страницы (js/app/router.js)
OLD_PATHS = (("/favorites", "/my/favorites"), ("/watching", "/my/continue"), ("/history", "/my/continue"),
             ("/my/watching", "/my/continue"), ("/my/history", "/my/continue"))


def _attach_redirect(app, path: str, target: str) -> None:
    """Постоянный переход 301 с path на target, строка запроса — как есть; GET и HEAD, как у всех страниц сайта."""
    @app.api_route(path, methods=PAGE_METHODS, include_in_schema=False)
    def _redirect(request: Request):
        """Старая закладка — на новый адрес, со строкой запроса."""
        return _moved(target, request)
