"""
Карточка «Поделиться» (поле card записи на стене и сообщений соцсети, docs/api/clients.md соцсети, раздел 5): вид
«Ж. Широкий кадр» — кадр 16:9, название, метка серии, метки тайтла, кнопка и описание; вся карточка — ссылка на url.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Всё — из записи страницы тайтла и карточки Shikimori (тот же запрос и кеш на сутки, что у страницы: /shiki/anime).
Кадр — первый кадр серии Shikimori, нет — постер страницы (og:image); адреса url и image — на нашем сайте, до 300
знаков. Описание — только русское (у Shikimori), без BB-кодов; нет — карточка без описания. Shikimori не ответил —
без описания и с постером, не 5xx. Строки режем сами по пределам договора, по границе слова.
"""
from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import quote

from fastapi import HTTPException

from core.classes import http_cache
from core.classes.http_cache import SHIKI_HEADERS, SHIKI_ORIGIN
from core.config.config import SITE_URL
from core.modules import title_cache, title_render

URL_MAX, TITLE_MAX, DESCR_MAX, BADGE_MAX, ACTION_MAX = 300, 200, 500, 40, 30
FACT_MAX, FACTS_MAX = 30, 4
# Вид тайтла по-русски — те же слова, что на странице (TYPE_RU, js/app/text.js)
KINDS = {"TV": "ТВ-сериал", "Movie": "Фильм", "OVA": "OVA", "ONA": "ONA", "Special": "Спешл", "Music": "Клип",
         "TV Special": "ТВ-спешл", "PV": "Промо", "CM": "Реклама"}
# BB-коды Shikimori, которые убирает страница (cleanBBCode, js/app/text.js): текст внутри остаётся
_BB = re.compile(r"\[/?(b|i|u|s|url[^\]]*|character[^\]]*|anime[^\]]*|manga[^\]]*|ranobe[^\]]*|person[^\]]*"
                 r"|studio[^\]]*|spoiler[^\]]*)\]", re.IGNORECASE)
_CYRILLIC = re.compile(r"[а-яё]", re.IGNORECASE)


def _cut(text: str, limit: int) -> str:
    """Строка не длиннее limit: длиннее — по последней границе слова с «…»."""
    text = " ".join(str(text).split())
    if len(text) <= limit:
        return text
    head = text[:limit - 1]
    space = head.rfind(" ")
    return (head[:space] if space > 0 else head).rstrip(" ,.;:—-") + "…"


def _episodes(n: int) -> str:
    """«1 серия», «2 серии», «5 серий»: 1 и 21 — «серия», 2–4 и 22–24 — «серии», 11–14 и прочие — «серий»."""
    one, few = n % 10 == 1 and n % 100 != 11, 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14
    return f"{n} {'серия' if one else 'серии' if few else 'серий'}"


def page_url(info: dict[str, Any], ep: int) -> str:
    """Адрес страницы тайтла, как в canonical; серия — ?ep=N&chat=0: страница откроет эту серию без чата (голая
    ?ep=N — ссылка ответа в чате серии). Длиннее URL_MAX — короткий /anime/{id}: 301 к canonical query сохраняет."""
    query = f"?ep={ep}&chat=0" if ep else ""
    url = title_cache.canonical_url(int(info["mal_id"]), info["slug"]) + query
    return url if len(url) <= URL_MAX else f"{SITE_URL}/anime/{int(info['mal_id'])}{query}"


def _image(shiki: dict[str, Any] | None, poster: str) -> str:
    """Кадр 16:9 через наш /proxy/img: первый кадр серии Shikimori; нет или адрес длиннее URL_MAX — постер; и он
    длиннее — без картинки."""
    shots = (shiki or {}).get("screenshots")
    first = shots[0].get("original") if isinstance(shots, list) and shots and isinstance(shots[0], dict) else ""
    frame = (SHIKI_ORIGIN + first if first.startswith("/") else first) if isinstance(first, str) else ""
    for src in (frame, poster):
        url = f"{SITE_URL}/proxy/img?url={quote(src, safe='')}" if src.startswith(("https://", "http://")) else ""
        if url and len(url) <= URL_MAX:
            return url
    return ""


def _description(shiki: dict[str, Any] | None) -> str:
    """Русское описание Shikimori без BB-кодов, вики-ссылки — словами; не русское или пустое — пусто."""
    raw = (shiki or {}).get("description")
    text = _BB.sub("", raw) if isinstance(raw, str) else ""
    text = re.sub(r"\[\[([^\]|]+)\|([^\]]+)\]\]", r"\2", text)
    text = re.sub(r"\[br\]", " ", re.sub(r"\[\[([^\]]+)\]\]", r"\1", text), flags=re.IGNORECASE)
    return _cut(text, DESCR_MAX) if _CYRILLIC.search(text) else ""


def _facts(info: dict[str, Any]) -> list[str]:
    """Метки: вид, год, число серий (у фильма нет), оценка «★ 8,1»; пустые пропускаются, не больше FACTS_MAX."""
    kind = str(info.get("kind") or "").strip()
    total, score = info.get("episodes_total"), info.get("score")
    score = score if isinstance(score, (int, float)) else 0
    facts = [KINDS.get(kind, kind), str(info.get("year") or ""),
             _episodes(total) if type(total) is int and total > 0 and kind != "Movie" else "",
             f"★ {score:.1f}".replace(".", ",") if score > 0 else ""]
    return [_cut(f, FACT_MAX) for f in facts if f][:FACTS_MAX]


def card(info: dict[str, Any], ep: int, shiki: dict[str, Any] | None) -> dict[str, Any]:
    """Карточка тайтла (ep 0) или серии ep; shiki — ответ Shikimori /api/animes/{id} или None. Пустые поля не шлём."""
    out: dict[str, Any] = {"url": page_url(info, ep), "title": _cut(title_render.title_name(info), TITLE_MAX)}
    extra = {"description": _description(shiki), "image": _image(shiki, str(info.get("poster_url") or "")),
             "badge": _cut(f"{ep} серия", BADGE_MAX) if ep else "", "facts": _facts(info)}
    out.update({key: value for key, value in extra.items() if value})
    return {**out, "action": _cut(f"Смотреть {ep} серию" if ep else "Смотреть", ACTION_MAX), "icon": "play"}


async def build(info: dict[str, Any], ep: int) -> dict[str, Any]:
    """Карточка с данными Shikimori из общего кеша; сбой, пауза после 429 или не 200 — без них."""
    try:
        content, _type, status = await http_cache.cached_fetch(
            "GET", f"{SHIKI_ORIGIN}/api/animes/{int(info['mal_id'])}", ttl=86400, timeout=10, headers=SHIKI_HEADERS)
        shiki = json.loads(content) if status == 200 else None
    except (HTTPException, ValueError):
        shiki = None
    return card(info, ep, shiki if isinstance(shiki, dict) else None)
