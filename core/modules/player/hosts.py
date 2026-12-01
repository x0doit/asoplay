"""
Прокси плеера, часть: VK.

Автор: Чепела Даниил Максимович.

Видео VK — в чистом кадре: master-плейлист и качества HLS из его встраивания (video_ext.php).
"""
from __future__ import annotations

import json
import logging
import re
from urllib.parse import urljoin, urlsplit

import httpx
from fastapi import Request
from fastapi.responses import Response

from core.modules.player import client as player_client
from core.modules.player.content import _decode_text
from core.modules.player.frame import _clean_video_frame, _cvh_error_frame
from core.modules.player.headers import _CHROME_UA, _headers_for_upstream, _page_origins

log = logging.getLogger("asoplay.player_proxy")

_VK_STREAM_KEYS = ("hls_ondemand", "hls")
_VK_MEDIA_HOSTS = ("okcdn.ru", "vkuser.net", "mycdn.me")


def _json_string_field(text: str, key: str) -> str:
    """Строковое поле JSON по ключу прямо из текста страницы; нет или не разобрать — пусто."""
    match = re.search(r'"%s"\s*:\s*"((?:[^"\\]|\\.)*)"' % re.escape(key), text)
    if not match:
        return ""
    try:
        return json.loads(f'"{match.group(1)}"')
    except ValueError:
        return ""


def _is_vk_media_url(url: str) -> bool:
    """Адрес медиа VK: https на его CDN (_VK_MEDIA_HOSTS)."""
    try:
        parsed = urlsplit(url)
    except ValueError:
        return False
    host = (parsed.hostname or "").lower()
    return parsed.scheme == "https" and any(host == h or host.endswith("." + h) for h in _VK_MEDIA_HOSTS)


def _hls_quality_sources(master_url: str, playlist: str) -> list[dict[str, str]]:
    """Качества из master-плейлиста HLS по высоте кадра, от лучшего; только адреса VK."""
    variants: dict[int, str] = {}
    stream_info = ""
    for line in playlist.splitlines():
        line = line.strip()
        if line.startswith("#EXT-X-STREAM-INF:"):
            stream_info = line
        elif stream_info and line and not line.startswith("#"):
            height = re.search(r"RESOLUTION=\d+x(\d+)", stream_info)
            url = urljoin(master_url, line)
            if height and _is_vk_media_url(url):
                variants.setdefault(int(height.group(1)), url)
            stream_info = ""
    return [{"label": f"{h}p", "url": variants[h]} for h in sorted(variants, reverse=True)]


async def _vk_frame(request: Request, ref: dict[str, str]) -> Response:
    """Видео VK в чистом плеере AsoPlay: без интерфейса VK и без рекламных скриптов обёртки."""
    params = {"oid": ref["oid"], "id": ref["id"], "hd": "2"}
    if ref.get("hash"):
        params["hash"] = ref["hash"]
    try:
        embed = await player_client._send(
            "GET", "https://vk.com/video_ext.php", params=params,
            headers={"Accept": "text/html,application/xhtml+xml", "User-Agent": _CHROME_UA},
            timeout=httpx.Timeout(12.0, connect=5.0),
        )
        embed.raise_for_status()
    except httpx.HTTPError as exc:
        log.info("vk embed unavailable: %s", type(exc).__name__)
        return _cvh_error_frame("Видео не загрузилось", "load_failed")
    text = _decode_text(embed)
    # Адреса потока привязаны к IP сервера, поэтому браузер играет их через /player/proxy.
    master = next((url for url in (_json_string_field(text, key) for key in _VK_STREAM_KEYS)
                   if _is_vk_media_url(url)), "")
    if not master:
        return _cvh_error_frame("Видео недоступно", "not_found")
    sources = [{"label": "Auto", "url": master}]
    try:
        playlist = await player_client._send("GET", master,
                                             headers=_headers_for_upstream(request, master, "https://vk.com/"),
                                             timeout=httpx.Timeout(8.0, connect=4.0))
        if playlist.status_code == 200:
            sources += _hls_quality_sources(master, _decode_text(playlist))
    except httpx.HTTPError:
        pass  # Auto всё равно играет адаптивный master-плейлист
    return _clean_video_frame(master, "https://vk.com/", element_id="av-vk-video", sources=sources,
                              page_origins=_page_origins(request))
