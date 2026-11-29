"""
Прокси плеера, часть: переписывание страниц.

Автор: Чепела Даниил Максимович.

Адреса в тегах и атрибутах страницы — через прокси, мост — в начало <head>; _rewrite_body выбирает переписывание по
типу ответа.
"""
from __future__ import annotations

import html
import re
from html.parser import HTMLParser

from core.config import config
from core.modules.player.content import _charset_from_content_type, _is_javascript, _is_playlist, _looks_textual
from core.modules.player.dash import _is_dash, _rewrite_mpd
from core.modules.player.frame import _bridge_script
from core.modules.player.rewrite_assets import _rewrite_css_urls, _rewrite_javascript, _rewrite_m3u8
from core.modules.player.urls import _module_proxy_url, _path_proxy_url, _proxy_url


class _ResourceTagParser(HTMLParser):
    """Разбор одного тега: имя и атрибуты."""
    def handle_starttag(self, tag, attrs):
        """Запомнить имя тега и его атрибуты."""
        self.tag = tag
        self.attrs = dict(attrs)


_INTEGRITY_ATTR_RE = re.compile(r"""\s+integrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", re.I)


def _rewrite_resource_tag(tag: str, base: str) -> str:
    """Тег script, link или iframe с адресами через прокси: модули — через /player/modules, iframe — как документ; у
    script и link снят integrity."""
    parsed = _ResourceTagParser()
    parsed.feed(tag)
    attrs = getattr(parsed, "attrs", {})
    tag_name = getattr(parsed, "tag", "")
    is_module = (
        tag_name == "script" and (attrs.get("type") or "").lower() == "module"
        or tag_name == "link" and "modulepreload" in (attrs.get("rel") or "").lower().split()
    )
    if tag_name in {"script", "link"}:
        # Прокси переписывает эти файлы, и хеш SRI заставил бы браузер их заблокировать.
        tag = _INTEGRITY_ATTR_RE.sub("", tag)
    return _rewrite_attrs(tag, base, module=is_module, document=tag_name == "iframe")


def _rewrite_attrs(text: str, base: str, *, module: bool = False, document: bool = False) -> str:
    """Адреса в src, href, poster, data, action и srcset — через прокси (модуль — /player/modules, документ —
    /player/documents); затем url() и @import."""
    def repl_attr(match: re.Match[str]) -> str:
        """Один атрибут с адресом: документ, модуль или обычный ресурс."""
        attr, quote_char, value = match.group(1), match.group(2), match.group(3)
        url = (_path_proxy_url(value, base, document=True) if document
               else _module_proxy_url(value, base) if module else _proxy_url(value, base))
        return f"{attr}{quote_char}{html.escape(url, quote=True)}{quote_char}"

    def repl_srcset(match: re.Match[str]) -> str:
        """srcset: каждый адрес набора — через прокси, описатели размеров как были."""
        attr, quote_char, value = match.group(1), match.group(2), match.group(3)
        parts = []
        for item in value.split(","):
            item = item.strip()
            if not item:
                continue
            bits = item.split()
            bits[0] = _proxy_url(bits[0], base)
            parts.append(" ".join(bits))
        return f"{attr}{quote_char}{html.escape(', '.join(parts), quote=True)}{quote_char}"

    text = re.sub(r"(\b(?:src|href|poster|data|action)\s*=\s*)(['\"])(.*?)(\2)", repl_attr, text, flags=re.I | re.S)
    text = re.sub(r"(\bsrcset\s*=\s*)(['\"])(.*?)(\2)", repl_srcset, text, flags=re.I | re.S)
    return _rewrite_css_urls(text, base)


def _rewrite_html(text: str, base: str) -> str:
    """Страница: адреса в script, link, iframe и атрибутах — через прокси, мост — сразу после <head> (нет его — в
    начало)."""
    chunks = re.split(r"(<script\b[^>]*>.*?</script\s*>|<(?:link|iframe)\b[^>]*>)", text, flags=re.I | re.S)
    rewritten: list[str] = []
    for chunk in chunks:
        if re.match(r"<script\b", chunk, flags=re.I):
            tag_match = re.match(r"(<script\b[^>]*>)(.*?)(</script\s*>)", chunk, flags=re.I | re.S)
            if tag_match:
                rewritten.append(_rewrite_resource_tag(tag_match.group(1), base) + tag_match.group(2) + tag_match.group(3))
            else:
                rewritten.append(_rewrite_attrs(chunk, base))
        elif re.match(r"<(?:link|iframe)\b", chunk, flags=re.I):
            rewritten.append(_rewrite_resource_tag(chunk, base))
        else:
            rewritten.append(_rewrite_attrs(chunk, base))
    text = "".join(rewritten)
    bridge = _bridge_script(base)
    if re.search(r"<head[^>]*>", text, re.I):
        return re.sub(r"(<head[^>]*>)", lambda m: m.group(1) + bridge, text, count=1, flags=re.I)
    return bridge + text


def _rewrite_body(content: bytes, content_type: str, base: str, *, frame: bool = False,
                  referer: str | None = None) -> bytes:
    """Тело ответа с адресами через прокси — по типу: страница, плейлист, манифест DASH, скрипт, стили, прочий текст;
    не текст и больше PLAYER_MAX_TEXT_REWRITE — как есть."""
    if len(content) > config.PLAYER_MAX_TEXT_REWRITE:
        return content
    charset = _charset_from_content_type(content_type)
    text = content.decode(charset, errors="ignore")
    ct = content_type.lower()
    if frame or "text/html" in ct or "application/xhtml+xml" in ct:
        text = _rewrite_html(text, base)
    elif _is_playlist(ct, base, content):
        text = _rewrite_m3u8(text, base, referer)
    elif _is_dash(ct, base, content):
        text = _rewrite_mpd(text, base)
    elif _is_javascript(ct, base):
        text = _rewrite_javascript(text, base)
    elif "css" in ct:
        text = _rewrite_css_urls(text, base)
    elif _looks_textual(ct):
        text = _rewrite_attrs(text, base)
    else:
        return content  # не текст — например, .mpd без <MPD> внутри: байты как есть, без перекодировки
    return text.encode(charset, errors="ignore")
