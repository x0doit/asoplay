"""
Заявленные краулеры — отказ 403 на /src/…, /player/… и страницах Kodik через прокси (З22): рендер краулера исполняет
скрипты страницы, ищет тайтлы у источников и тянет видео через наш прокси. Так же — /proxy/… (кроме /proxy/img) и
/shiki/… (З22.1): robots.txt их закрывает, а запрос краулера — наш запрос к Shikimori, Jikan и AniList с их пределами.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Правило по UA строгое — людей не задевает. Заявленный краулер: в UA ссылка «+http://…» или «+https://…» (так
подписаны Googlebot, bingbot, YandexBot, Meta) или имя из NAMES целым словом. Пустой UA или его нет — человек. Голое
«bot» не признак (оно есть у телефонов CUBOT), HeadlessChrome без ссылки — тоже (на нём наши пробы). Отказ ставят сами
роутеры (dependencies=[Depends(refuse)]) — до обработчика, то есть до любого запроса к источникам, CVH, Kodik и
каталогам; /proxy/img — в своём роутере (core/api/sections/images.py), без отказа: картинки robots.txt разрешает.
Журнал: одна строка INFO на имя в час, у «other» (поймала только ссылка) — кусок UA до 80 печатных знаков; память
строк сбрасывается раз в час и больше NAMES + 1 не бывает.
"""
from __future__ import annotations

import logging
import re
import time

from fastapi import HTTPException, Request

log = logging.getLogger("asoplay")

NAMES = ("meta-externalagent", "meta-webindexer", "meta-externalads", "facebookexternalhit", "googlebot", "bingbot",
         "yandexbot", "yandexrenderresourcesbot", "applebot", "duckduckbot", "baiduspider", "petalbot", "bytespider",
         "gptbot", "claudebot", "ccbot", "amazonbot", "semrushbot", "ahrefsbot", "mj12bot", "dotbot")
_NAME = re.compile(r"(?<![a-z0-9-])(" + "|".join(map(re.escape, NAMES)) + r")(?![a-z0-9-])", re.I)
_LINK = re.compile(r"\+https?://", re.I)
_UNPRINTABLE = re.compile(r"[^\x20-\x7e]")
HOUR = 3600.0
SAMPLE = 80  # знаков UA в строке журнала у «other»

_clock = time.monotonic
_logged: set[str] = set()  # имена, о которых в этот час уже есть строка
_hour_started: float | None = None


def crawler_name(ua: str | None) -> str | None:
    """Имя заявленного краулера по UA: из NAMES или «other» — нашлась только ссылка «+http…»; человек, пустой UA или
    его нет — None."""
    if not ua:
        return None
    found = _NAME.search(ua)
    if found:
        return found.group(1).lower()
    return "other" if _LINK.search(ua) else None


def _family(path: str) -> str:
    """Раздел адреса для журнала: /src, /player, /proxy, /shiki или kodik."""
    return next((f for f in ("/src", "/player", "/proxy", "/shiki") if path.startswith(f + "/")), "kodik")


def _note(name: str, ua: str, path: str) -> None:
    """Строка INFO об отказе — первая для имени в этом часу; остальные молчат. Час начался — память строк заново."""
    global _hour_started
    now = _clock()
    if _hour_started is None or now - _hour_started >= HOUR:
        _logged.clear()
        _hour_started = now
    if name in _logged:
        return
    _logged.add(name)
    if name == "other":
        sample = _UNPRINTABLE.sub("?", ua)[:SAMPLE]
        log.info("crawler refused: other (%s), UA %r; further refusals this hour are not logged", _family(path), sample)
    else:
        log.info("crawler refused: %s (%s); further refusals this hour are not logged", name, _family(path))


async def refuse(request: Request) -> None:
    """Зависимость роутеров /src, /player, страниц Kodik и каталога (/proxy/jikan, /proxy/anilist, /shiki): заявленный
    краулер — 403 crawler, человек — дальше."""
    ua = request.headers.get("user-agent") or ""
    name = crawler_name(ua)
    if name is None:
        return
    _note(name, ua, request.url.path)
    raise HTTPException(403, "crawler")
