"""
Прокси плеера, часть: реклама в ответах.

Автор: Чепела Даниэль Максимович.

Рекламные ключи в JSON и их вырезка из ответов API CVH.
"""
from __future__ import annotations

import json
from urllib.parse import urlparse

from core.modules.player.content import _charset_from_content_type

_AD_PAYLOAD_KEYS = {
    "ad",
    "ads",
    "adtag",
    "adtagurl",
    "adurl",
    "adurls",
    "adunit",
    "adunits",
    "adsenabled",
    "advert",
    "advertising",
    "vast",
    "vpaid",
    "preroll",
    "prerolls",
    "midroll",
    "midrolls",
    "pauseroll",
    "pauserolls",
    "postroll",
    "postrolls",
    "rollad",
    "banner",
    "banners",
    "commercial",
    "promo",
    "promos",
    "trackingurls",
}


def _strip_ad_payload(value):
    """Данные без рекламных ключей (_AD_PAYLOAD_KEYS) в словарях и списках на любой глубине."""
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            if str(key).lower() in _AD_PAYLOAD_KEYS:
                continue
            out[key] = _strip_ad_payload(item)
        return out
    if isinstance(value, list):
        return [_strip_ad_payload(item) for item in value]
    return value


def _strip_cvh_ads(content: bytes, content_type: str, url: str) -> bytes:
    """Ответ API CVH (plapi.cdnvideohub.com, JSON) без рекламных ключей; другие хосты, не JSON и то, что не разобрать, —
    как есть."""
    parsed = urlparse(url)
    if parsed.netloc.lower() != "plapi.cdnvideohub.com":
        return content
    if "json" not in (content_type or "").lower():
        return content
    try:
        data = json.loads(content.decode(_charset_from_content_type(content_type), errors="strict"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return content
    cleaned = _strip_ad_payload(data)
    return json.dumps(cleaned, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
