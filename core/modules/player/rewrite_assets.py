"""
Прокси плеера, часть: переписывание стилей, плейлистов и скриптов.

Автор: Чепела Даниэль Максимович.

url() и @import в CSS, адреса m3u8 (строки рекламы — вон), правки известных скриптов CVH, Cast, Kodik и Alloha.
"""
from __future__ import annotations

import logging
import re
from urllib.parse import urljoin, urlparse

from core.modules.player.urls import _is_alloha_base, _is_kodik_base, _proxy_url

log = logging.getLogger("asoplay.player_proxy")

_AD_TEXT_RE = re.compile(
    r"(casino|bookmaker|betting|vulkan|1xbet|pin[-\s]?up|av\s*casino|"
    r"werbung|\u0440\u0435\u043a\u043b\u0430\u043c|\u043a\u0430\u0437\u0438\u043d\u043e|"
    r"\u0441\u0442\u0430\u0432\u043a|\u0431\u0443\u043a\u043c\u0435\u043a\u0435\u0440|"
    r"advert|preroll|vast|vpaid|popunder)",
    re.I,
)
# Рост переписи плейлиста: строка-сегмент обычного плейлиста вырастает на ~310 Б (адрес через прокси со страницей), так
# что 5400 сегментов (3 часа по 2 с) — это ~1,6 МБ; крошечные строки при адресе плейлиста в 4 КБ дали бы ×4000
_M3U8_GROWTH_LIMIT = 4 * 1024 * 1024
# url(…) в стилях: с кавычкой — до той же кавычки перед «)», без неё — до первой «)»
_URL_OPEN = re.compile(r"url\(\s*", re.I)
_QUOTE_CLOSE = re.compile(r"(['\"])\s*\)")
_SPACES_PAREN = re.compile(r"\s*\)")
_SPACE = re.compile(r"\s")


def _sub_css_urls(text: str, repl) -> str:
    """То же, что re.sub(r"url\\(\\s*(['\\"]?)(.*?)\\1\\s*\\)", лямбда m: repl(m[1], m[2]), text, flags=re.I | re.S),
    но за один проход и без перебора назад. У регулярного выражения два квадратичных случая: url(" без пары «")»
    сначала просматривает весь остаток и лишь потом берёт вариант без кавычки — на каждом url( заново; а серия пробелов,
    за которой не «)», заново просматривается с каждой своей позиции. Здесь границы находятся прямо: заранее известны
    последняя «)» и последние «")» и «')», с кавычкой — первая такая же кавычка, за которой пробелы и «)», без неё —
    первая «)», и значение кончается перед пробелами у неё."""
    last_paren = text.rfind(")")
    last_close = {m.group(1): m.start() for m in _QUOTE_CLOSE.finditer(text)}
    out: list[str] = []
    last = pos = 0
    while (opening := _URL_OPEN.search(text, pos)) is not None:
        inner = opening.end()
        if inner > last_paren:
            break                                    # дальше нет «)»: ни один url( уже не закроется
        quote = text[inner] if text[inner] in "'\"" else ""
        if quote and last_close.get(quote, -1) > inner:
            at = text.find(quote, inner + 1)         # такая кавычка с «)» после неё есть — цикл до неё дойдёт
            while (closing := _SPACES_PAREN.match(text, at + 1)) is None:
                at = text.find(quote, at + 1)
            value, end = text[inner + 1:at], closing.end()
        else:
            quote, paren = "", text.find(")", inner)
            stop = paren
            while stop > inner and _SPACE.match(text, stop - 1):
                stop -= 1
            value, end = text[inner:stop], paren + 1
        out += [text[last:opening.start()], repl(quote, value)]
        last = pos = end
    out.append(text[last:])
    return "".join(out)


def _rewrite_css_urls(text: str, base: str) -> str:
    """url(…) и @import в стилях — через прокси."""
    def repl_url(quote_char: str, value: str) -> str:
        """url(…) — через прокси."""
        return f"url({quote_char}{_proxy_url(value.strip(), base)}{quote_char})"

    def repl_import(match: re.Match[str]) -> str:
        """@import — через прокси."""
        quote_char = match.group(1)
        value = match.group(2)
        return f"@import {quote_char}{_proxy_url(value, base)}{quote_char}"

    text = _sub_css_urls(text, repl_url)
    return re.sub(r"@import\s+(['\"])(.*?)\1", repl_import, text, flags=re.I | re.S)


def _rewrite_m3u8(text: str, base: str, referer: str | None = None) -> str:
    # Записи разрешаются от плейлиста, а Referer остаётся страничным, как прислал бы браузер:
    # CDN Alloha отвечает 403, если вложенные плейлисты приходят с master-плейлистом в Referer.
    """Плейлист m3u8: адреса записей — через прокси, строка с признаком рекламы и запись после неё — вон. Рост больше
    _M3U8_GROWTH_LIMIT (он считается по ходу, до сборки ответа) — плейлист как есть и строка в журнал."""
    def proxied(value: str) -> str:
        """Адрес записи — от плейлиста, Referer — страницы."""
        return _proxy_url(urljoin(base, value), referer or base)

    def repl_uri(match: re.Match[str]) -> str:
        """URI="…" в строке-теге — через прокси."""
        return f'{match.group(1)}"{proxied(match.group(2))}"'

    out: list[str] = []
    skip_next_uri = False
    grown = 0
    for line in text.splitlines():
        stripped = line.strip()
        lower = stripped.lower()
        if _AD_TEXT_RE.search(stripped):
            skip_next_uri = True
            continue
        if stripped.startswith("#"):
            entry = re.sub(r'(URI=)"([^"]+)"', repl_uri, line, flags=re.I)
        elif skip_next_uri:
            skip_next_uri = False
            continue
        else:
            entry = proxied(stripped) if stripped else stripped
        grown += len(entry) - len(line)
        if grown > _M3U8_GROWTH_LIMIT:
            # Строка в журнал — хост из base, размер входа и предел; без адреса: в нём бывают токены
            log.warning("player proxy passed an m3u8 playlist as is: its growth is over the %d limit "
                        "(host %s, input %d characters)", _M3U8_GROWTH_LIMIT, urlparse(base).hostname, len(text))
            return text
        out.append(entry)
    return "\n".join(out) + ("\n" if text.endswith("\n") else "")


def _rewrite_javascript(text: str, base: str) -> str:
    """Правки известных скриптов: API CVH — на /player/cvh-api, порядок кандидатов загрузчика Cast, проба CDN у Kodik —
    через сервер, спрайт Plyr у Alloha — с его хоста; прочее как есть."""
    parsed = urlparse(base)
    host = parsed.netloc.lower()
    if host.endswith("player.cdnvideohub.com") and "plapi.cdnvideohub.com" in text:
        text = text.replace("https://plapi.cdnvideohub.com", "/player/cvh-api")
    # Правим только известные необязательные пробы; незнакомые версии источника работают как есть.
    if host == "www.gstatic.com" and parsed.path == "/cv/js/sender/v1/cast_sender.js":
        entry = "F=function(a){a.length?E(a.shift(),function(){F(a)}):G()}"
        if text.count(entry) == 1:
            text = text.replace(entry, entry.replace(
                "F=function(a){", "F=function(a){if(window.__asoplayPrepareCast)window.__asoplayPrepareCast(a);",
            ), 1)
        else:
            log.warning("Cast loader changed; leaving its candidate order unchanged")
    if _is_kodik_base(base):
        probe = ('$.ajax({url:cdnCheckLink,type:"GET",cache:!1,'
                 'success:function(e){playerSettings.cdnIsWorking=!0},'
                 'error:function(e){playerSettings.cdnIsWorking=!1}})')
        if text.count(probe) == 1:
            text = text.replace(probe, (
                '(window.__asoplayCheckCdn?window.__asoplayCheckCdn(cdnCheckLink,'
                'function(available){playerSettings.cdnIsWorking=available}):' + probe + ')'
            ), 1)
    # Plyr встраивает спрайт с другого хоста; свой остался бы ссылками <use>, а их песочница блокирует.
    if _is_alloha_base(base) and text.count("'/images/allplay.svg'") == 1:
        text = text.replace("'/images/allplay.svg'", "'https://alloha.yani.tv/images/allplay.svg'")
    return text
