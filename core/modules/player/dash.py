"""
Прокси плеера, часть: манифесты DASH.

Автор: Чепела Даниил Максимович.

Манифест ли это DASH и его перепись: у адресов кусков — абсолютная база у источника. Куски в манифесте бывают
относительными (init-stream0.m4s), а манифест приходит через /player/proxy?url=…, и плеер достроил бы их от адреса
прокси. Разбор — строками и только поиском вперёд (str.find): XML-разборщик на чужом входе открыл бы внешние сущности
и «миллиард смешков», а регулярка вида <!--.*?--> на незакрытом теге квадратична.
"""
from __future__ import annotations

import html
import re
from urllib.parse import urljoin, urlsplit

_DASH_TYPE = "application/dash+xml"
# Элемент MPD в начале тела: до него бывают объявление XML и комментарии
_MPD_START = re.compile(rb"<MPD[\s>]")
# Где теги — не теги: комментарии и CDATA (открывающая метка → закрывающая)
_OPAQUE = {"<!--": "-->", "<![CDATA[": "]]>"}
_PERIOD = re.compile(r"<Period[\s>/]")
_BASE_OPEN = re.compile(r"<BaseURL(?=[\s>/])")


def _dash_hint(content_type: str, url: str) -> bool:
    """Похоже ли на манифест DASH до чтения тела: dash+xml в типе или .mpd в конце пути."""
    return "dash+xml" in (content_type or "").lower() or urlsplit(url).path.lower().endswith(".mpd")


def _is_dash(content_type: str, url: str, content: bytes) -> bool:
    """Манифест ли это DASH: признак по типу или пути и элемент <MPD в первых 4 КБ тела."""
    return _dash_hint(content_type, url) and _MPD_START.search(content[:4096]) is not None


def _xml_text(value: str) -> str:
    """Текст для элемента XML: & < > — сущностями."""
    return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _mask(text: str) -> str:
    """Текст той же длины, где комментарии и CDATA — пробелами; незакрытый — до конца. Позиция ищется только вперёд."""
    out, pos = [], 0
    following = {opener: text.find(opener) for opener in _OPAQUE}
    while True:
        live = [(at, opener) for opener, at in following.items() if at >= 0]
        if not live:
            break
        start, opener = min(live)
        end = text.find(_OPAQUE[opener], start + len(opener))
        end = len(text) if end < 0 else end + len(_OPAQUE[opener])
        out += [text[pos:start], " " * (end - start)]
        pos = end
        for name, at in following.items():
            if 0 <= at < pos:
                following[name] = text.find(name, pos)
    out.append(text[pos:])
    return "".join(out)


def _rewrite_mpd(text: str, base: str) -> str:
    """Манифест DASH с абсолютной <BaseURL> на уровне MPD — адресом манифеста у источника.

    Нет её — вставляется перед первым <Period>; есть, но относительная, — делается абсолютной от адреса манифеста;
    абсолютная остаётся как есть; пустая <BaseURL/> — это сам адрес манифеста. BaseURL ниже (в Period, AdaptationSet,
    Representation) не трогается: они достраиваются от MPD. Комментарии и CDATA не в счёт. Без <Period> или с
    незакрытой BaseURL — манифест как есть. Куски затем идут абсолютными адресами, и мост кадра ведёт их через
    /player/proxy со страницей плеера в base."""
    masked = _mask(text)
    period = _PERIOD.search(masked)
    if period is None:
        return text
    top, pieces, last, pos, found = period.start(), [], 0, 0, False
    while (opening := _BASE_OPEN.search(masked, pos, top)) is not None:
        found = True
        tag_end = masked.find(">", opening.end(), top)
        if tag_end < 0:
            return text
        if masked[tag_end - 1] == "/":
            pieces.append(text[last:opening.start()] + f"<BaseURL>{_xml_text(base)}</BaseURL>")
            last = pos = tag_end + 1
            continue
        close = masked.find("</BaseURL", tag_end + 1, top)
        if close < 0:
            return text
        value = html.unescape(text[tag_end + 1:close]).strip()
        pieces.append(text[last:tag_end + 1] + _xml_text(urljoin(base, value)))
        last = pos = close
    if not found:
        return text[:top] + f"<BaseURL>{_xml_text(base)}</BaseURL>" + text[top:]
    return "".join(pieces) + text[last:]
