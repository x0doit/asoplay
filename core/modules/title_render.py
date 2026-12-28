"""
HTML страниц тайтлов: оболочка SPA (design/EDDAS/index.html) с мета-тегами, превью Open Graph и JSON-LD.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Сайт — одностраничное приложение, но у каждого тайтла есть HTML по настоящему адресу: настоящие title, description
и robots, превью Open Graph, описание TVSeries / Movie в JSON-LD из кеша страниц (core/modules/title_cache.py).
Описание везде русское: описание Shikimori из кеша, нет его — фраза из фактов (core/functions/title_text.py).
Его читают поисковики и превью ссылок, а SPA загружается поверх того же HTML. Без тайтла — общая оболочка (главная,
каталог, личные разделы), для тайтла, которого нет в MAL, — заглушка 404. read_shell и override_head берёт и
страница профиля (core/modules/profile_pages.py).
"""
from __future__ import annotations

import html
import json
import re
from typing import Any
from urllib.parse import quote

from fastapi.responses import HTMLResponse

from core.config.config import AUTHOR_NAME, AUTHOR_URL, SITE_NAME, SITE_URL
from core.functions import site_settings, theme, title_text
from core.modules import title_cache, title_markup


# ---------- HTML rendering ----------
# JSON внутри <script> (JSON-LD, предзагрузка): < > & и U+2028/U+2029 — экранами \uXXXX, тег изнутри не закрыть
_SCRIPT_SAFE = {ord("<"): "\\u003c", ord(">"): "\\u003e", ord("&"): "\\u0026", 0x2028: "\\u2028", 0x2029: "\\u2029"}


def script_json(data: Any, *, compact: bool = False) -> str:
    """JSON для вставки внутрь <script>: имя или название вида «</script><script>» остаётся текстом. compact — без
    пробелов после «,» и «:» (кадр плеера)."""
    return json.dumps(data, ensure_ascii=False, separators=(",", ":") if compact else None).translate(_SCRIPT_SAFE)


def read_shell() -> str:
    """Оболочка SPA — design/EDDAS/index.html с подставленными наборами и версиями (core/functions/theme.py: тема
    сверяется с диском не чаще раза в 2 секунды) и адресом сайта вместо {site_url} в разметке WebSite."""
    return theme.shell().replace("{site_url}", SITE_URL)


def override_head(shell: str, *, title: str | None = None,
                  description: str | None = None, robots: str | None = None) -> str:
    """Заменяет существующий <title> / <meta name=description> / <meta name=robots> в HTML-оболочке (иначе браузер
    показывал первый, дефолтный <title> из index.html). Замена — функцией: «\\1» в имени или названии — просто текст."""
    if title is not None:
        shell = re.sub(
            r"<title>[^<]*</title>",
            lambda _: f"<title>{html.escape(title)}</title>",
            shell, count=1,
        )
    if description is not None:
        shell = re.sub(
            r'<meta\s+name=(?:"|\')description(?:"|\')\s+content=(?:"|\')[^"\'>]*(?:"|\')\s*/?>',
            lambda _: f'<meta name="description" content="{html.escape(description)}" />',
            shell, count=1, flags=re.IGNORECASE,
        )
    if robots is not None:
        shell = re.sub(
            r'<meta\s+name=(?:"|\')robots(?:"|\')\s+content=(?:"|\')[^"\'>]*(?:"|\')\s*/?>',
            lambda _: f'<meta name="robots" content="{html.escape(robots)}" />',
            shell, count=1, flags=re.IGNORECASE,
        )
    return shell


def title_name(info: dict[str, Any]) -> str:
    """Главное название тайтла: русское, иначе английское, иначе «Anime #id»."""
    return info.get("title_ru") or info.get("title_en") or f"Anime #{info['mal_id']}"


def head_title(info: dict[str, Any]) -> str:
    """<title> страницы тайтла; его же показывает карточка ссылки на стене соцсети («Поделиться»)."""
    return f"{title_name(info)} — смотреть онлайн | {SITE_NAME}"


def adult_page(info: dict[str, Any]) -> bool:
    """Страница 18+: пометка панели Anime Social, жанр «Хентай» или «Эротика» либо рейтинг Rx каталога. Метка для
    SafeSearch поисковиков; людям страница открыта, как всем."""
    rating = str((info.get("snapshot") or {}).get("rating") or "")
    return (site_settings.adult(int(info["mal_id"])) or rating.startswith("Rx")
            or bool({"Hentai", "Erotica"} & set(info.get("genres") or [])))


def render_title_page(info: dict[str, Any], recs: str = "") -> HTMLResponse:
    """Страница тайтла: title, description и robots в head, canonical, Open Graph и JSON-LD; данные тайтла для SPA
    (av-preload, со снимком); у записи со снимком — каркас первой отрисовки (recs — плитки «Похожего»), без него —
    noscript для поисковиков без JS."""
    title_ru = info.get("title_ru") or ""
    title_en = info.get("title_en") or ""
    title_jp = info.get("title_jp") or ""
    main_title = title_name(info)
    synopsis = title_text.without_kana_notes(info.get("synopsis") or "").strip()
    description = synopsis if title_text.has_cyrillic(synopsis) else title_text.facts_phrase(main_title, info)
    short_desc = title_text.head_text(description)
    poster = info.get("poster_url") or ""
    og_image = f"{SITE_URL}/proxy/img?url={quote(poster, safe='')}" if poster else ""  # наш адрес, как на сайте
    year = info.get("year") or ""
    kind = info.get("kind") or ""
    episodes_total = info.get("episodes_total") or ""
    score = info.get("score")
    canonical = title_cache.canonical_url(int(info["mal_id"]), info["slug"])

    all_titles = [t for t in [title_ru, title_en, title_jp] if t]
    alt_titles = ", ".join(all_titles[1:])

    jsonld: dict[str, Any] = {
        "@context": "https://schema.org",
        "@type": "Movie" if kind.lower() == "movie" else "TVSeries",
        "name": main_title,
        "alternateName": all_titles[1:] if len(all_titles) > 1 else None,
        "image": og_image or None,
        "description": description,
        "url": canonical,
        "inLanguage": "ru",
        "author": {"@type": "Person", "name": AUTHOR_NAME, "url": AUTHOR_URL},
        "publisher": {"@type": "Organization", "name": SITE_NAME, "url": SITE_URL},
    }
    if year:
        jsonld["datePublished"] = str(year)
    if episodes_total and kind.lower() != "movie":
        jsonld["numberOfEpisodes"] = int(episodes_total)
    # Оценки каталога в разметке нет: правила поисковиков не разрешают чужие оценки (оценка остаётся в preload)
    jsonld = {k: v for k, v in jsonld.items() if v is not None}

    page_title = head_title(info)
    head_extra = (
        f'<meta name="author" content="{html.escape(AUTHOR_NAME)} (x0doit)">\n'
        f'<link rel="canonical" href="{html.escape(canonical)}">\n'
        + ('<meta name="rating" content="adult">\n' if adult_page(info) else '')
        + f'<meta property="og:type" content="video.tv_show">\n'
        f'<meta property="og:site_name" content="{html.escape(SITE_NAME)}">\n'
        f'<meta property="og:title" content="{html.escape(main_title)}">\n'
        f'<meta property="og:description" content="{html.escape(short_desc)}">\n'
        f'<meta property="og:url" content="{html.escape(canonical)}">\n'
        + (f'<meta property="og:image" content="{html.escape(og_image)}">\n' if og_image else '')
        + f'<meta name="twitter:card" content="summary_large_image">\n'
        + (f'<meta property="og:locale" content="ru_RU">\n')
        + f'<script type="application/ld+json">{script_json(jsonld)}</script>\n'
    )

    preload_json = {
        "kind": "anime",
        "mal_id": int(info["mal_id"]),
        "slug": info["slug"],
        "canonical": canonical,
        "title_ru": title_ru,
        "title_en": title_en,
        "title_jp": title_jp,
        "synopsis": synopsis,
        "poster_url": poster,
        "banner_url": info.get("banner_url") or "",
        "year": year,
        "kind": kind,
        "airing_status": info.get("airing_status") or "",
        "episodes_total": info.get("episodes_total"),
        "score": score,
        "genres": info.get("genres") or [],
        "snapshot": info.get("snapshot"),
    }
    # <script type="application/json"> — RAWTEXT: сущности HTML внутри не раскрываются, а закрыть тег не даёт script_json
    preload_script = '<script id="av-preload" type="application/json">' + script_json(preload_json) + "</script>"

    # Запись со снимком — каркас первой отрисовки (core/modules/title_markup.py); без снимка для поисковиков без JS —
    # <noscript>: название, другие названия и то же описание, что в head
    body = title_markup.render(info, recs) if info.get("snapshot") else (
        f'<noscript><h1>{html.escape(main_title)}</h1>'
        + (f'<p>{html.escape(alt_titles)}</p>' if alt_titles else '')
        + f'<p>{html.escape(description)}</p>'
        + f'<p><a href="{SITE_URL}">{html.escape(SITE_NAME)}</a> — каталог аниме</p>'
        + '</noscript>'
    )

    shell = read_shell()
    shell = override_head(shell, title=page_title, description=short_desc,
                          robots="index, follow, max-image-preview:large")
    shell = shell.replace("<!--av:head-extra-->", head_extra, 1)
    shell = shell.replace("<!--av:preload-->", preload_script, 1)
    shell = shell.replace("<!--av:noscript-->", body, 1)
    # no-cache (не max-age=300): адреса файлов темы в оболочке несут версию по содержимому (?v=), и новый
    # выпуск доходит до человека сразу, а не через 5 минут кеша самой HTML-оболочки. Тело shell'а маленькое,
    # revalidate дёшев.
    return HTMLResponse(shell, headers={"Cache-Control": "no-cache"})


def render_generic(*, title: str | None = None, description: str | None = None,
                   robots: str | None = None) -> HTMLResponse:
    """Общая оболочка без тайтла, с карточкой сайта для превью ссылок; title, description и robots — свои у адреса
    (каталог), без них — прежние из оболочки."""
    shell = override_head(read_shell(), title=title, description=description, robots=robots)
    head_extra = (
        f'<meta name="author" content="{html.escape(AUTHOR_NAME)} (x0doit)">\n'
        f'<meta property="og:type" content="website">\n'
        f'<meta property="og:site_name" content="{html.escape(SITE_NAME)}">\n'
        f'<meta property="og:title" content="{html.escape(title or f"{SITE_NAME} — смотреть аниме онлайн")}">\n'
        f'<meta property="og:url" content="{SITE_URL}/">\n'
    )
    shell = shell.replace("<!--av:head-extra-->", head_extra, 1)
    shell = shell.replace("<!--av:preload-->", "", 1)
    shell = shell.replace("<!--av:noscript-->", "", 1)
    return HTMLResponse(shell, headers={"Cache-Control": "no-cache"})  # no-cache — как у страницы тайтла


def render_missing_title(mal_id: int, slug: str) -> HTMLResponse:
    """SSR-заглушка для удалённого/несуществующего MAL ID."""
    canonical = f"{SITE_URL}/anime/{mal_id}"
    page_title = f"Аниме #{mal_id} не найдено — {SITE_NAME}"
    head_extra = f'<link rel="canonical" href="{html.escape(canonical)}">\n'
    search_hint = slug.replace("-", " ") if slug else ""
    noscript = (
        "<noscript>"
        f"<h1>Аниме не найдено</h1>"
        f"<p>Идентификатор #{mal_id} отсутствует в MyAnimeList.</p>"
        + (f'<p>Попробуйте найти: <a href="/search?q={html.escape(search_hint)}">{html.escape(search_hint)}</a></p>'
           if search_hint else "")
        + f'<p><a href="{SITE_URL}">На главную {html.escape(SITE_NAME)}</a></p>'
        + "</noscript>"
    )
    shell = read_shell()
    shell = override_head(shell,
                          title=page_title,
                          description="Запрошенная страница аниме не найдена.",
                          robots="noindex, follow")
    shell = shell.replace("<!--av:head-extra-->", head_extra, 1)
    shell = shell.replace("<!--av:preload-->", "", 1)
    shell = shell.replace("<!--av:noscript-->", noscript, 1)
    return HTMLResponse(shell, status_code=404,
                        headers={"Cache-Control": "public, max-age=60"})
