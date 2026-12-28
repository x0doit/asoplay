"""
Карта сайта и robots.txt: /sitemap.xml и /robots.txt.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

В карте сайта — главная, разделы каталога, жанры (из готового ответа каталога) и
страницы тайтлов из кеша (core/modules/title_cache.py): до 5000
последних, без скрытых панелью Anime Social и без lastmod. robots.txt закрывает от поисковиков аккаунт, вход, прокси
и служебные адреса, кроме картинок /proxy/img (на них — og:image и image страниц тайтлов; длинное правило сильнее
короткого), и называет карту сайта.
"""
from __future__ import annotations

import asyncio
import html

from fastapi import APIRouter
from fastapi.responses import PlainTextResponse, Response

from core.classes.db import connect
from core.config.config import AUTHOR_NAME, AUTHOR_URL, SITE_NAME, SITE_URL
from core.functions import site_settings
from core.modules import genre_markup, title_cache

router = APIRouter()


def _live_titles() -> list:
    """Номера и имена в адресе страниц тайтлов из кеша — до 5000 последних."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(
            """SELECT mal_id, slug FROM aviev_title_pages
                WHERE publish_state='live'
                ORDER BY cached_at DESC LIMIT 5000"""
        )
        return cur.fetchall()


@router.get("/sitemap.xml")
async def sitemap() -> Response:
    """Карта сайта: главная, разделы каталога, жанры и до 5000 страниц тайтлов из кеша, кроме
    скрытых панелью. Без lastmod: время записи кеша — не время правки страницы, а недостоверный lastmod поисковики не
    учитывают."""
    rows, genres = await asyncio.to_thread(_live_titles), await genre_markup.genres()
    xml = ['<?xml version="1.0" encoding="UTF-8"?>']
    xml.append('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')
    xml.append(f"<url><loc>{html.escape(SITE_URL)}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>")
    for path in ("/top", "/season", "/trending", "/movies"):
        xml.append(
            f"<url><loc>{html.escape(SITE_URL + path)}</loc><changefreq>daily</changefreq><priority>0.8</priority></url>"
        )
    for genre_id, name in sorted(genres.items()):
        loc = html.escape(SITE_URL + genre_markup.path(genre_id, name))
        xml.append(f"<url><loc>{loc}</loc><changefreq>weekly</changefreq><priority>0.5</priority></url>")
    for mal_id, slug in (r for r in rows if not site_settings.hidden(int(r[0]))):
        loc = html.escape(title_cache.canonical_url(int(mal_id), slug))
        xml.append(f"<url><loc>{loc}</loc><changefreq>weekly</changefreq><priority>0.6</priority></url>")
    xml.append("</urlset>")
    return Response(
        "\n".join(xml),
        media_type="application/xml",
        headers={"Cache-Control": "public, max-age=1800"},
    )


@router.get("/robots.txt", response_class=PlainTextResponse)
def robots() -> PlainTextResponse:
    """robots.txt: что закрыто от поисковиков и где карта сайта. Плеер (/player/ и страницы Kodik через прокси) закрыт:
    там кадры и видео, а не страницы; страница каталога /season без «/» открыта."""
    lines = [
        f"# {SITE_NAME} — (c) {AUTHOR_NAME} ({AUTHOR_URL})",
        "User-agent: *",
        "Allow: /",
        "Disallow: /account/",
        "Disallow: /auth/",
        "Disallow: /my/",
        "Disallow: /login",
        "Allow: /proxy/img",
        "Disallow: /proxy/",
        "Disallow: /shiki/",
        "Disallow: /src/",
        "Disallow: /player/",
        "Disallow: /season/",
        "Disallow: /serial/",
        "Disallow: /episode/",
        "Disallow: /seria/",
        "Disallow: /video/",
        "Disallow: /uv/",
        "Disallow: /random",
        "Disallow: /health",
        "Disallow: /sources",
        f"Sitemap: {SITE_URL}/sitemap.xml",
    ]
    return PlainTextResponse(
        "\n".join(lines) + "\n",
        headers={"Cache-Control": "public, max-age=3600"},
    )
