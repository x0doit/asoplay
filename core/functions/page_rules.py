"""
Правила страницы для разметки сервера: пробелы и длина строк, как у JS, числа, как их пишет шаблон JS,
encodeURIComponent, адрес картинки (js/shared/images.js), длительность серии, «настоящий тайтл» и повторы по
названиям Jikan (js/app/text.js, js/app/cards.js).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Разметку сервера (core/modules/title_markup.py, core/modules/title_links.py) страница потом перенимает: те же тексты и
тот же отбор — ничего на месте не меняется. Правило меняется на странице — меняется и здесь.
"""
from __future__ import annotations

import re
from typing import Any
from urllib.parse import quote, urlsplit

from core.functions import site_settings

# Пробелы String.prototype.trim и \s у JS — свой набор: не str.strip и не \s Python
_SPACES = ("\t\n\v\f\r \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
           "\u2028\u2029\u202f\u205f\u3000\ufeff")
_WS = "[\t\n\v\f\r \xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]"
NON_ANIME_TYPES = {"Music", "CM", "PV"}
MIN_EPISODE_DURATION = 8
MIN_MOVIE_DURATION = 40


def trim(text: str) -> str:
    """text.trim() у JS."""
    return text.strip(_SPACES)


def js_len(text: str) -> int:
    """Длина строки, как text.length у JS: в единицах UTF-16."""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def js_cut(text: str, limit: int) -> str:
    """text.slice(0, limit) у JS — limit единиц UTF-16; половина пары суррогатов на границе отпадает."""
    if js_len(text) <= limit:
        return text
    return text.encode("utf-16-le", "surrogatepass")[:2 * limit].decode("utf-16-le", "ignore")


def js_num(value: Any) -> str:
    """Число, как его пишет шаблон JS (`${n}`): 7.0 — «7», 8.62 — «8.62»."""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def ru_int(value: Any) -> str:
    """Целое, как Number(n).toLocaleString("ru-RU"): разряды через неразрывный пробел (1 234 567)."""
    return f"{int(value):,}".replace(",", "\xa0")


def uri_component(text: str) -> str:
    """encodeURIComponent: кроме A–Z, a–z, 0–9 и - _ . ! ~ * ' ( ) — всё в %XX из UTF-8."""
    return quote(text, safe="-_.!~*'()")


def _host(url: str) -> str:
    """Хост адреса, который /proxy/img примет (hostOf страницы): http или https, без логина, порт обычный, хост из
    a-z, 0-9, точки и дефиса; иначе пусто."""
    if not re.match(r"https?://", url, re.I):
        return ""
    if re.search(r"[%@\\]", re.split(r"[/?#]", re.sub(r"^https?://", "", url, flags=re.I), maxsplit=1)[0]):
        return ""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return ""
    if parts.username is not None or parts.password is not None or port not in (None, 80, 443):
        return ""
    host = re.sub(r"\.\Z", "", parts.hostname or "")  # одна точка на конце, как replace(/\.$/, "")
    return host if re.fullmatch(r"[a-z0-9.-]+", host) else ""


def img_url(url: str) -> str:
    """Адрес картинки для src, как images.url страницы: хост из списка /proxy/img (site_settings.img_hosts) — через
    /proxy/img, иначе как есть; пусто — пусто."""
    if not url:
        return ""
    host = _host(url)
    if host and any(host == h or host.endswith("." + h) for h in site_settings.img_hosts()):
        return "/proxy/img?url=" + uri_component(url)
    return url


def episode_minutes(duration: Any) -> int | None:
    """Минуты серии из строки Jikan («1 hr 30 min», «24 min per ep»), как parseEpDurationMin; ноль или нет — None."""
    if not duration:
        return None
    text = str(duration)
    hours = re.search(r"([0-9]+)" + _WS + r"*hr", text, re.I)
    minutes = re.search(r"([0-9]+)" + _WS + r"*min", text, re.I)
    total = int(hours.group(1) if hours else 0) * 60 + int(minutes.group(1) if minutes else 0)
    return total or None


def real_anime(item: dict[str, Any], ctx: str = "") -> bool:
    """Тайтл для выдачи (_isRealAnime): не клип, не реклама и не PV; серия не короче MIN_EPISODE_DURATION минут, фильм
    — MIN_MOVIE_DURATION, а в выдаче «Фильмы» (ctx movies) порог фильма — для любого вида."""
    if item.get("type") in NON_ANIME_TYPES:
        return False
    minutes = episode_minutes(item.get("duration"))
    if minutes is not None:
        if item.get("type") == "Movie" or ctx == "movies":
            return minutes >= MIN_MOVIE_DURATION
        return minutes >= MIN_EPISODE_DURATION
    return True


def norm_title(text: Any) -> str:
    """Название для сравнения, как normTitle страницы."""
    s = re.sub("[\x00-\x1f]", "", str(text or "").lower())
    s = re.sub(r"[:!?.,'\"`()\[\]{}\-–—_/\\]+", " ", s)
    s = re.sub(_WS + r"+(season|part|cour|tv|ova|ona|movie|sp|special)" + _WS + r"*[0-9]*\Z", "", s, flags=re.I)
    s = re.sub(_WS + r"+[0-9]+\Z", "", s)
    return trim(re.sub(_WS + "+", " ", s))


def series_key(text: Any) -> str:
    """Ключ серии для повторов, как seriesKey: normTitle, затем без порядкового номера на конце («2nd»), пока он
    есть."""
    key = norm_title(text)
    while True:
        cut = re.sub(_WS + r"+[0-9]+(st|nd|rd|th)\Z", "", key)
        if cut == key:
            return key
        key = norm_title(cut)


def drop_title_repeats(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Тайтлы без повторов по названиям Jikan (dropTitleRepeats): ключи — серии title и title_english; тайтл, у
    которого любой ключ уже был, выпадает, иначе его ключи идут в виденные."""
    seen: set[str] = set()
    out = []
    for item in items:
        keys = list(dict.fromkeys(k for k in (series_key(item.get("title")), series_key(item.get("title_english")))
                                  if k))
        if any(k in seen for k in keys):
            continue
        seen.update(keys)
        out.append(item)
    return out
