"""
Каркас страницы тайтла на сервере: та же разметка, что первая отрисовка страницы (animeShellHtml и renderAnimeShell,
js/app/anime-shell-html.js и anime-shell.js), — у записи кеша со снимком (core/modules/title_snapshot.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Здесь шапка: постер, метки, названия (размер h1 — как fitHeroTitle), оценка, серии, длительность, жанры с темами,
начало описания, кнопки, ссылки на MyAnimeList, Shikimori и AniList, трейлер. Ниже шапки — title_markup_body.py.
Что зависит от человека («В список», «В избранное», звёзды «Ваша оценка»), сервер рисует скрытым (visibility:
hidden): место то же, показывает страница. Скрытые меню (список, озвучка) не рисуются. Страница узнаёт каркас по
data-ssr="anime:{id}" и не ставит «Загружаем аниме…»; свою разметку она кладёт на то же место.
"""
from __future__ import annotations

import html
import re
from typing import Any

from core.classes.http_cache import SHIKI_ORIGIN
from core.functions import site_settings
from core.functions.page_rules import img_url, js_cut, js_len, js_num, trim, uri_component
from core.functions import title_text
from core.functions.title_text import GENRE_IDS, GENRES, KINDS, STATUSES, genre_slug
from core.modules import title_markup_body

esc = html.escape
_TONES = {"Онгоинг": "ed-status--brand", "Вышло": "ed-status--success", "Анонс": "ed-status--warning"}
HIDDEN = title_markup_body.HIDDEN


def _title_size(text: str) -> str:
    """--title-size заголовка по длине названия в единицах UTF-16, как fitHeroTitle (js/app/text.js)."""
    n = js_len(text)
    size = "18px" if n > 180 else "22px" if n > 140 else "26px" if n > 100 else "32px" if n > 70 else (
        "38px" if n > 45 else "")
    return f' style="--title-size:{size}"' if size else ""


def _synopsis(text: str) -> str:
    """Описание, как у страницы: русское — как есть, иное (Jikan) — без «[…]» (у JS «.» не берёт концы строк)."""
    if re.search("[\u0400-\u04ff]", text):
        return trim(text)
    return trim(re.sub("\\[[^\n\r\u2028\u2029]*?\\]", "", text))


def duration_text(raw: str) -> str:
    """Длительность по-русски, как у страницы: «23 min per ep» — «23 мин / эп» (замены — по первому вхождению)."""
    text = raw.replace("per ep", "/эп.", 1).replace("min", "мин", 1)
    text = re.sub(r"[\t\n\v\f\r \xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*/"
                  r"[\t\n\v\f\r \xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*", " / ", text, count=1)
    return re.sub(r"\.\Z", "", text)


def link(href: str, label: str) -> str:
    """Внешняя ссылка-кнопка (externalLink страницы)."""
    return (f'<a href="{esc(href)}" target="_blank" rel="noopener" class="ed-btn ed-btn--ghost ed-btn--sm">{label}'
            '<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>')


def genre_link(name: str) -> str:
    """Жанр в каркасе: ссылка на его страницу, а без номера — текст (как genreLink страницы)."""
    text, number = esc(GENRES.get(name, name)), GENRE_IDS.get(name)
    return f'<a class="genre-link" href="/genre/{number}/{genre_slug(name)}">{text}</a>' if number else text


def facts(info: dict[str, Any]) -> dict[str, Any]:
    """Строки каркаса из записи и снимка — как их готовит renderAnimeShell."""
    snap = info["snapshot"]
    ru, en = info.get("title_ru") or "", info.get("title_en") or ""
    synopsis = _synopsis(title_text.without_kana_notes(info.get("synopsis") or ""))
    status = info.get("airing_status") or ""
    status_ru = STATUSES.get(status, status)
    kind = info.get("kind") or ""
    trailer = snap.get("trailer") or ""
    return {
        "mal_id": int(info["mal_id"]), "main": ru or en, "orig": en if ru else "", "jp": info.get("title_jp") or "",
        "synopsis": synopsis, "short": js_cut(synopsis, 260) + ("…" if js_len(synopsis) > 260 else ""),
        "genres": ", ".join(genre_link(g) for g in [*(info.get("genres") or []), *snap.get("themes", [])]),
        "trailer": trailer,
        "trailer_button": ('<button class="ed-btn ed-btn--secondary cinema-trailer-action" type="button" '
                           'data-open-trailer aria-haspopup="dialog"><i class="fab fa-youtube" aria-hidden="true">'
                           '</i>Трейлер</button>') if trailer else "",
        "duration": duration_text(snap["duration"]) if snap.get("duration") not in (None, "", "Unknown") else "",
        "kind": kind, "kind_ru": KINDS.get(kind, kind), "status": status,
        "chip": f'<span class="ed-status {_TONES.get(status_ru, "")}">{esc(status_ru)}</span>' if status_ru else "",
        "year": info.get("year"), "episodes": info.get("episodes_total"), "score": snap.get("score"),
    }


def render(info: dict[str, Any], recs: str = "") -> str:
    """Каркас тайтла записи со снимком: шапка здесь, остальное — title_markup_body; recs — плитки «Похожего»."""
    f = facts(info)
    snap, mal_id, main = info["snapshot"], f["mal_id"], f["main"]
    adult = ('<span class="ed-status ed-status--danger title-adult" title="Только для взрослых">18+</span>'
             if site_settings.adult(mal_id) else "")
    repost_hidden = " hidden" if site_settings.hidden(mal_id) else ""
    stats = "\n".join([
        f'<span class="title-score"><i class="fas fa-star" aria-hidden="true"></i>{js_num(f["score"])}</span>'
        if f["score"] else "",
        f'<span>{js_num(f["episodes"])} эп.</span>' if f["episodes"] else "",
        f'<span>{esc(f["duration"])}</span>' if f["duration"] else "",
        f'<span class="title-stats__genres">{f["genres"]}</span>' if f["genres"] else ""])
    links = "\n".join([
        link(snap["url"], "MyAnimeList") if snap.get("url") else "",
        link(f"{SHIKI_ORIGIN}/animes?search={uri_component(main)}", "Shikimori"),
        link(f"https://anilist.co/search/anime?search={uri_component(main)}", "AniList")])
    trailer = (f'<div class="cinema-trailer">\n<button class="ed-vcard__thumb cinema-trailer-preview" type="button" '
               f'data-open-trailer aria-label="Смотреть трейлер" aria-haspopup="dialog">\n<img '
               f'src="https://i.ytimg.com/vi/{f["trailer"]}/hqdefault.jpg" alt="" width="480" height="360" '
               f'decoding="async" />\n<span class="ed-vcard__play"></span>\n</button>\n'
               f'<div class="ed-vcard__meta">Трейлер на YouTube</div>\n</div>') if f["trailer"] else ""
    return (
        f'<div class="title-page" data-ssr="anime:{mal_id}">\n'
        f'<section class="ed-panel title-hero{" has-trailer" if f["trailer"] else ""}" id="avHero" '
        'aria-labelledby="avHeroTitle">\n'
        '<div class="title-cover" id="avHeroCover" hidden><img alt="" id="avHeroCoverImg" decoding="async" /></div>\n'
        '<div class="title-hero__body">\n'
        '<button type="button" class="title-poster cinema-poster" aria-label="Открыть постер">\n'
        '<i class="fas fa-film" aria-hidden="true"></i>\n'
        f'<img src="{esc(img_url(info.get("poster_url") or ""))}" alt="" onerror="this.remove()" />\n</button>\n'
        '<div class="title-head">\n<div class="title-tags">\n'
        + (f'<span>{esc(f["kind_ru"])}</span>\n' if f["kind"] else "")
        + (f'<span>{js_num(f["year"])}</span>\n' if f["year"] else "")
        + f'{f["chip"]}\n{adult}\n</div>\n'
        f'<h1 class="title-name" id="avHeroTitle"{_title_size(main)}>{esc(main)}</h1>\n'
        f'<p class="title-original" id="avHeroSub">{esc(", ".join(x for x in (f["orig"], f["jp"]) if x))}</p>\n'
        '</div>\n<div class="title-meta">\n'
        f'<div class="title-stats">\n{stats}\n</div>\n'
        f'<p class="title-desc" id="avHeroDesc">{esc(f["short"])}</p>\n</div>\n'
        '<div class="title-actions">\n'
        '<button class="ed-btn ed-btn--primary" id="avCtaPlay" type="button"><i class="fas fa-play" '
        'aria-hidden="true"></i>Смотреть</button>\n'
        f'{f["trailer_button"]}\n'
        f'<div class="list-picker" id="avListPicker"{HIDDEN}>\n'
        '<button class="ed-btn ed-btn--secondary list-picker-trigger" id="avListPickerBtn" type="button" '
        'aria-haspopup="menu" aria-expanded="false" aria-controls="avListPickerPop">\n'
        '<i class="fas fa-list" aria-hidden="true"></i><span class="list-picker-label">В список</span>'
        '<span class="ed-badge ed-badge--muted list-picker-auto" title="Статус выставлен автоматически" hidden>'
        'авто</span><i class="fas fa-chevron-down list-picker-chev" aria-hidden="true"></i>\n</button>\n</div>\n'
        f'<button class="ed-btn ed-btn--secondary" id="avFavBtn" type="button" aria-pressed="false"{HIDDEN}>\n'
        '<i class="far fa-star fav-icon" aria-hidden="true"></i><span class="fav-label">В избранное</span>\n'
        '</button>\n'
        f'<button class="ed-btn ed-btn--secondary" id="avRepostBtn" type="button"{repost_hidden}>\n'
        '<i class="fas fa-share" aria-hidden="true"></i><span>Поделиться</span>\n</button>\n</div>\n'
        f'<div class="title-links">\n{links}\n</div>\n'
        f'{trailer}\n</div>\n</section>\n'
        + title_markup_body.render(info, f, recs)
        + '</div>'
    )
