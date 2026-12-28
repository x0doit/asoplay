"""
Каркас страницы тайтла ниже шапки — как первая отрисовка страницы (animeShellHtml, js/app/anime-shell-html.js):
место блока друзей, строка о поддержке соцсети, полоса сезонов, плеер с «Ищем источники…», «Эпизоды» с «Ищем
источник…», панели «Описание» со сведениями, «Персонажи» с заглушками и «Похожее».

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Шапку и строки сведений готовит core/modules/title_markup.py. Полоса сезонов сразу заполнена, как после
renderSeasonsBar (js/app/anime-extras.js); звёзды «Ваша оценка» — как после renderRatingStars, но скрыты: подпись
зависит от человека. Подписи плеера и «Ищем источник…» сервер кладёт в data-text (их рисует
css/title/03-player-layout.css): на вид то же, а в тексте страницы для поисковиков их нет. «Похожее» — плитки сервера (core/modules/title_links.py), нет их — строка загрузки страницы.
"""
from __future__ import annotations

import html
import re
from typing import Any

from core.config import animesocial
from core.functions.page_rules import js_num, ru_int

esc = html.escape
HIDDEN = ' style="visibility:hidden"'  # зависит от человека: место занято, показывает страница
# Виды связей MAL по-русски — LABELS полосы сезонов; ключ — в нижнем регистре
_LABELS = {"side story": "Побочная история", "summary": "Пересказ", "alternative version": "Альтернативная версия",
           "parent story": "Основная история", "alternative setting": "Другой сеттинг", "full story": "Полная версия",
           "spin-off": "Спин-офф", "character": "Те же персонажи", "other": "Другое"}


def loading(text: str = "Загружаем…") -> str:
    """Строка загрузки со спиннером (loadingBlock страницы)."""
    return f'<div class="ed-loading"><span class="ed-spinner" aria-hidden="true"></span>{esc(text)}</div>'


def quiet_loading(text: str) -> str:
    """Та же строка загрузки, но подпись рисует стиль из data-text: служебным словам плеера в тексте страницы для
    поисковиков не место."""
    return f'<div class="ed-loading" data-text="{esc(text)}"><span class="ed-spinner" aria-hidden="true"></span></div>'


def seasons_bar(info: dict[str, Any]) -> str:
    """Полоса сезонов, как после renderSeasonsBar: приквелы, сам тайтл, сиквелы с «N-й сезон», за ними прочие связи с
    русской подписью; связей нет — полоса скрыта."""
    head = '<nav class="seasons-bar" id="avSeasonsBar" aria-label="Сезоны и связанные тайтлы"'
    relations = info["snapshot"].get("relations") or []
    if not relations:
        return head + " hidden></nav>"
    kind = lambda r, name: re.fullmatch(name, r["relation"], re.I)  # noqa: E731 — /^prequel$/i
    chain = [*(r for r in relations if kind(r, "prequel")), {"current": True},
             *(r for r in relations if kind(r, "sequel"))]
    tabs = []
    for i, item in enumerate(chain, 1):
        label = f'<span class="season-lbl">{i}-й сезон</span>'
        if item.get("current"):
            name = info.get("title_en") or ""
            tabs.append(f'<span class="season-tab is-active" aria-current="page">{label}'
                        f'<span class="season-name">{esc(name)}</span></span>')
        else:
            tabs.append(f'<a class="season-tab" href="/anime/{item["mal_id"]}/">{label}'
                        f'<span class="season-name">{esc(item["name"])}</span></a>')
    for r in relations:
        if not kind(r, "prequel|sequel"):
            tabs.append(f'<a class="season-tab" href="/anime/{r["mal_id"]}/"><span class="season-lbl">'
                        f'{esc(_LABELS.get(r["relation"].lower(), r["relation"]))}</span>'
                        f'<span class="season-name">{esc(r["name"])}</span></a>')
    return head + ">" + "".join(tabs) + "</nav>"


def rate_block() -> str:
    """Звёзды «Ваша оценка», как после renderRatingStars у гостя, — скрытые: подпись и звёзды показывает страница."""
    stars = "".join(f'<button type="button" class="rate-star" title="Оценить на {i}" aria-label="Оценить на {i} из 10" '
                    'aria-pressed="false"><i class="fas fa-star" aria-hidden="true"></i></button>'
                    for i in range(1, 11))
    return (f'<span class="rate-block" id="avRate" role="group" aria-label="Ваша оценка"{HIDDEN}>{stars}'
            '<span class="rate-label">Войдите, чтобы оценить</span></span>')


_PLAYER = (
    '<section class="ed-panel sp-player" id="avPlayerCard" aria-label="Плеер">\n<div class="sp-head">\n'
    '<div class="sp-ep" id="avEpInfo"></div>\n'
    '<button class="ed-btn ed-btn--secondary ed-btn--sm sp-dub-trigger" id="avDubTrigger" type="button" '
    'aria-haspopup="dialog" aria-expanded="false" aria-controls="avDubPop">\n<i class="fas fa-microphone" '
    'aria-hidden="true"></i><span class="sp-dub-label" data-text="Озвучка"></span><i class="fas fa-chevron-down sp-dub-chev" '
    'aria-hidden="true"></i>\n</button>\n</div>\n'
    '<div class="sp-video">\n<div id="artplayer"></div>\n<div class="sp-skips" id="avSkips">\n'
    '<button class="sp-skip sp-skip--op" id="avSkipOp" type="button" hidden>\n<i class="fas fa-forward" '
    'aria-hidden="true"></i><span data-text="Пропустить опенинг"></span></button>\n'
    '<button class="sp-skip sp-skip--next" id="avSkipNext" type="button" hidden>\n<span data-text="Следующая серия"></span>'
    '<i class="fas fa-forward-step" aria-hidden="true"></i></button>\n</div>\n'
    '<div class="player-overlay" id="avPlayerOverlay">\n<span class="ed-spinner spinner" aria-hidden="true"></span>\n'
    '<div id="avPlayerStatus" data-text="Ищем источники…"></div>\n</div>\n</div>\n'
    '<div class="sp-foot">\n<div class="sp-prev-next">\n'
    '<button class="ed-btn ed-btn--ghost ed-btn--sm sp-nav" id="avPrevEp" type="button"><i class="fas '
    'fa-backward-step" aria-hidden="true"></i><span data-text="Предыдущая"></span></button>\n'
    '<button class="ed-btn ed-btn--ghost ed-btn--sm sp-nav" id="avNextEp" type="button"><span data-text="Следующая"></span><i '
    'class="fas fa-forward-step" aria-hidden="true"></i></button>\n</div>\n<div class="sp-tools">\n'
    '<button class="ed-btn ed-btn--ghost ed-btn--sm sp-report" id="avReportBtn" type="button" title="Сообщить '
    'модераторам, что видео не работает"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span data-text="Не '
    'работает"></span></button>\n'
    '<button class="ed-btn ed-btn--ghost ed-btn--sm sp-repost" id="avRepostEpBtn" type="button" hidden>\n'
    '<i class="fas fa-share" aria-hidden="true"></i><span data-text="Поделиться"></span></button>\n</div>\n'
    '<label class="ed-switch sp-auto"><span data-text="Автопереключение серий"></span><input type="checkbox" role="switch" '
    'id="avAutoNext" /></label>\n</div>\n</section>\n'
)
_EPISODES = (
    '<aside class="ep-sidebar">\n<section class="ed-panel ep-panel" aria-labelledby="avEpTitle">\n'
    '<div class="ed-panel__head"><span id="avEpTitle">Эпизоды</span><span class="ep-count" id="avEpCount"></span>'
    '</div>\n<div class="ed-panel__body">\n<div class="ed-search ep-search-wrap" hidden>\n'
    '<i class="ed-search__icon fas fa-search" aria-hidden="true"></i>\n<input type="search" class="ed-search__input '
    'ep-search" id="avEpSearch" placeholder="Номер или название" aria-label="Найти серию" />\n</div>\n'
    f'<div class="episodes-list" id="avEpisodesList">{quiet_loading("Ищем источник…")}</div>\n'
    '</div>\n</section>\n</aside>\n'
)
_CHARS = (
    '<section class="ed-panel" aria-labelledby="avCharsTitle">\n<div class="ed-panel__head"><span id="avCharsTitle">'
    'Персонажи</span></div>\n<div class="ed-panel__body">\n<div class="chars-grid" id="avChars">\n'
    + '<div class="char char-skeleton" aria-hidden="true"><span class="char-img"></span><span class="char-info">'
      '<span class="skeleton-line"></span><span class="skeleton-line is-short"></span></span></div>' * 6
    + '\n</div>\n</div>\n</section>\n'
)


def _about(info: dict[str, Any], f: dict[str, Any]) -> str:
    """Панель «Описание»: текст и сведения (статус, тип, год, серии, длительность, рейтинг, студии, жанры, оценка
    MyAnimeList с голосами) и «Ваша оценка»."""
    snap = info["snapshot"]
    votes = f'{ru_int(snap["scored_by"])} голосов' if snap.get("scored_by") else ""
    rows = "\n".join([
        f'<dt>Статус</dt><dd>{f["chip"]}</dd>' if f["status"] else "",
        f'<dt>Тип</dt><dd>{esc(f["kind_ru"])}</dd>' if f["kind"] else "",
        f'<dt>Год</dt><dd>{js_num(f["year"])}</dd>' if f["year"] else "",
        f'<dt>Серий</dt><dd>{js_num(f["episodes"])}</dd>' if f["episodes"] else "",
        f'<dt>Длительность</dt><dd>{esc(f["duration"])}</dd>' if f["duration"] else "",
        f'<dt>Возрастной рейтинг</dt><dd>{esc(snap["rating"])}</dd>' if snap.get("rating") else "",
        f'<dt>Студии</dt><dd>{", ".join(map(esc, snap["studios"]))}</dd>' if snap.get("studios") else "",
        f'<dt>Жанры</dt><dd>{f["genres"]}</dd>' if f["genres"] else "",
        (f'<dt>Оценка MyAnimeList</dt><dd><span class="title-score"><i class="fas fa-star" aria-hidden="true"></i>'
         f'{js_num(f["score"])}</span> <span class="muted">{votes}</span></dd>') if f["score"] else "",
        f'<dt>Ваша оценка</dt><dd>{rate_block()}</dd>'])
    text = esc(f["synopsis"]) if f["synopsis"] else '<span class="muted">Описания пока нет.</span>'
    return ('<section class="ed-panel" aria-labelledby="avAboutTitle">\n<div class="ed-panel__head"><span '
            'id="avAboutTitle">Описание</span></div>\n<div class="ed-panel__body info-body">\n'
            f'<div class="prose synopsis" id="avSynopsis">{text}</div>\n'
            f'<dl class="ed-kv content-main-info">\n{rows}\n</dl>\n</div>\n</section>\n')


def render(info: dict[str, Any], f: dict[str, Any], recs: str) -> str:
    """Каркас ниже шапки; f — строки сведений (title_markup.facts), recs — плитки «Похожего» или пусто."""
    social = animesocial.public_view()
    site_url = social.get("site_url") or "https://animesocial.online"
    site_name = social.get("site_name") or "AnimeSocial"
    compact = f'<div class="trailer-compact-action">{f["trailer_button"]}</div>\n' if f["trailer"] else ""
    grid = (f'<div class="ed-grid av-grid recs-grid" id="avRecs" data-ssr-tiles>{recs}</div>' if recs
            else f'<div class="ed-grid av-grid recs-grid" id="avRecs">{loading()}</div>')
    return (
        '<section class="ed-panel title-friends" id="avTitleFriends" aria-labelledby="avTitleFriendsHead" hidden>'
        '</section>\n'
        '<div class="ed-note av-support" role="note">\n<i class="fas fa-handshake" aria-hidden="true"></i>\n'
        f'<div>AsoPlay работает при поддержке <a href="{esc(site_url)}" target="_blank" rel="noopener">'
        f'{esc(site_name)}</a> — первой социальной сети для анимешников.</div>\n</div>\n'
        '<div class="title-layout detail-grid">\n<div class="watch-main">\n'
        f'{compact}{seasons_bar(info)}\n{_PLAYER}</div>\n{_EPISODES}'
        '<div class="detail-main">\n'
        f'{_about(info, f)}{_CHARS}'
        '<section class="ed-panel recs-panel" aria-labelledby="avRecsTitle">\n<div class="ed-panel__head"><span '
        f'id="avRecsTitle">Похожее</span></div>\n<div class="ed-panel__body">\n{grid}\n</div>\n</section>\n'
        '</div>\n</div>\n'
    )
