"""
Прокси плеера, часть: типы содержимого.

Автор: Чепела Даниэль Максимович.

Текст ли ответ, его кодировка и сам текст, JavaScript ли это, плейлист ли HLS.
"""
from __future__ import annotations

import re
from urllib.parse import urlsplit

import httpx

_TEXT_TYPES = (
    "text/",
    "application/javascript",
    "application/x-javascript",
    "application/json",
    "application/vnd.apple.mpegurl",
    "application/x-mpegurl",
    "application/xml",
    "application/xhtml+xml",
    "image/svg+xml",
)


def _looks_textual(content_type: str) -> bool:
    """Текстовый ли тип содержимого: страница, скрипт, JSON, плейлист, XML, SVG."""
    ct = (content_type or "").split(";", 1)[0].strip().lower()
    return any(ct.startswith(prefix) for prefix in _TEXT_TYPES)


def _charset_from_content_type(content_type: str) -> str:
    """Кодировка из Content-Type; нет её — utf-8."""
    match = re.search(r"charset\s*=\s*([^\s;]+)", content_type or "", re.I)
    if not match:
        return "utf-8"
    return match.group(1).strip("\"'") or "utf-8"


def _is_javascript(content_type: str, url: str = "") -> bool:
    """JavaScript ли это: по типу содержимого или по .js в конце адреса."""
    ct = (content_type or "").split(";", 1)[0].strip().lower()
    return ct in {"application/javascript", "application/x-javascript", "text/javascript"} or url.lower().endswith(".js")


def _decode_text(response: httpx.Response) -> str:
    """Текст ответа в его кодировке (иначе utf-8); байты, которые не разобрать, пропускаются."""
    encoding = response.encoding or "utf-8"
    return response.content.decode(encoding, errors="ignore")


_HLS_TYPE = "application/vnd.apple.mpegurl"


def _is_playlist(content_type: str, url: str, content: bytes = b"") -> bool:
    """Плейлист ли это: mpegurl в типе, .m3u8 или .m3u в пути, #EXTM3U в начале тела."""
    return ("mpegurl" in content_type.lower()
            or urlsplit(url).path.lower().endswith((".m3u8", ".m3u"))
            or content.lstrip(b"\xef\xbb\xbf \t\r\n").startswith(b"#EXTM3U"))
