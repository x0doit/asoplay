"""
Прокси плеера, часть: качество Kodik по умолчанию.

Автор: Чепела Даниэль Максимович.

Kodik начинает серию с качества default из своего ответа /ftor, а выбор зрителя держит сам: ключ quality в
хранилище кадра, его мост несёт между кадрами (design/EDDAS/player/bridge/01-shield.js). Здесь default — самое
высокое качество из ключей links: без сохранённого выбора Kodik начинает с него. Выбор самого высокого пункта меню
мост не хранит, так что и после него следующая серия начинается со своего самого высокого. Сами ссылки не читаются.
"""
from __future__ import annotations

import json
from urllib.parse import urlparse

from core.modules.player.content import _charset_from_content_type
from core.modules.player.urls import _is_kodik_base


def _highest_kodik_default(content: bytes, content_type: str, url: str) -> bytes:
    """Ответ /ftor Kodik с default = самое высокое качество из ключей links (тип default прежний: число или строка).
    Другие адреса, не JSON, незнакомая кодировка, ответ без default или без числовых ключей links, default уже
    самый высокий — как есть."""
    if not _is_kodik_base(url) or urlparse(url).path != "/ftor":
        return content
    try:
        data = json.loads(content.decode(_charset_from_content_type(content_type), errors="strict"))
    except (UnicodeDecodeError, LookupError, json.JSONDecodeError):
        return content
    links = data.get("links") if isinstance(data, dict) else None
    keys = [int(key) for key in links if str(key).isdigit()] if isinstance(links, dict) else []
    if not keys or "default" not in data:
        return content
    top = str(max(keys)) if isinstance(data["default"], str) else max(keys)
    if data["default"] == top:
        return content
    data["default"] = top
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
