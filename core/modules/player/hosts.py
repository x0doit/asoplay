"""
Прокси плеера, часть: VK.

Автор: Чепела Даниэль Максимович.

Видео VK — в чистом кадре: master-плейлист и качества HLS из его встраивания (video_ext.php). Новое встраивание
(SPA vkvideo-embed, 12.2026) потока в странице не держит: его даёт video.getEmbed, как самому SPA. К потоку — от его
собственного адреса, без страниц VK.
"""
from __future__ import annotations

import json
import logging
import re
from urllib.parse import urljoin, urlsplit

import httpx
from fastapi import Request
from fastapi.responses import Response

from core.functions.selfcheck import window as selfcheck_window
from core.modules.player import client as player_client, frame_lib
from core.modules.player.content import _decode_text
from core.modules.player.frame import _clean_video_frame, _cvh_error_frame
from core.modules.player.headers import _CHROME_UA, _headers_for_upstream, _page_origins

log = logging.getLogger("asoplay.player_proxy")

_VK_STREAM_KEYS = ("hls_ondemand", "hls")
_VK_MEDIA_HOSTS = ("okcdn.ru", "vkuser.net", "mycdn.me")
# Вызов, которым SPA встраивания берёт поток: версия API и client_id его веб-клиента, как у самого SPA. Анонимный
# токен (webToken) и хеш видео (video.getHashes в apiPrefetchCache) — из той же страницы встраивания.
_VK_EMBED_API = "https://api.vk.ru/method/video.getEmbed"
_VK_EMBED_QUERY = {"v": "5.291", "client_id": "6287487"}
_VK_TOKEN_RE = re.compile(r'webToken:\s*\{"access_token":"(anonym\.[\w.\-]+)"')
_VK_HASHES_RE = re.compile(r'"method":"video\.getHashes","request":\{"video":"(-?\d+_\d+)"\}'
                           r'[^{}]*"response":\{[^{}]*"video":"([0-9a-f]{1,64})"')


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


def _vk_embed_fields(text: str, ref: dict[str, str]) -> dict[str, str] | None:
    """Поля video.getEmbed из страницы встраивания: анонимный токен и хеш видео (из адреса или из video.getHashes
    этого же видео); чего-то нет — None."""
    token = _VK_TOKEN_RE.search(text)
    hashes = _VK_HASHES_RE.search(text)
    own = hashes and hashes.group(1) == f"{ref['oid']}_{ref['id']}"
    video_hash = ref.get("hash") or (hashes.group(2) if own else "")
    if not token or not video_hash:
        return None
    return {"owner_id": ref["oid"], "video_id": ref["id"], "hash": video_hash, "access_token": token.group(1)}


async def _vk_embed_master(text: str, ref: dict[str, str]) -> str:
    """Адрес потока из video.getEmbed, как его берёт SPA встраивания: без кук, без Origin и Referer; нет — пусто. В
    журнал — только вид сбоя или код ошибки VK: в запросе токен."""
    fields = _vk_embed_fields(text, ref)
    if not fields:
        return ""
    try:
        answer = await player_client._send(
            "POST", _VK_EMBED_API, params=_VK_EMBED_QUERY, data=fields,
            headers={"Accept": "application/json", "User-Agent": _CHROME_UA},
            timeout=httpx.Timeout(12.0),
        )
        answer.raise_for_status()
        data = answer.json()
        if isinstance(data, dict) and isinstance(data.get("error"), dict):
            log.info("vk embed api error %s", data["error"].get("error_code"))
            return ""
        files = data["response"]["video"]["files"]
        urls = [files.get(key) for key in _VK_STREAM_KEYS]
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as exc:
        log.info("vk embed api unavailable: %s", type(exc).__name__)
        return ""
    return next((url for url in urls if isinstance(url, str) and _is_vk_media_url(url)), "")


async def vk_master(ref: dict[str, str]) -> str:
    """Адрес потока видео VK: из встраивания (video_ext.php), а нет в нём — из video.getEmbed; потока нет — пусто. Сбой
    сети и статус ошибки встраивания — исключение httpx. Без запроса зрителя: тем же шагом идёт проба самопроверки."""
    params = {"oid": ref["oid"], "id": ref["id"], "hd": "2"}
    if ref.get("hash"):
        params["hash"] = ref["hash"]
    embed = await player_client._send(
        "GET", "https://vk.com/video_ext.php", params=params,
        headers={"Accept": "text/html,application/xhtml+xml", "User-Agent": _CHROME_UA},
        timeout=httpx.Timeout(12.0),
    )
    embed.raise_for_status()
    text = _decode_text(embed)
    # Адреса потока привязаны к IP сервера, поэтому браузер играет их через /player/proxy. Старое встраивание держит
    # поток в странице, новое (SPA) — нет: его даёт video.getEmbed.
    return next((url for url in (_json_string_field(text, key) for key in _VK_STREAM_KEYS)
                 if _is_vk_media_url(url)), "") or await _vk_embed_master(text, ref)


async def _vk_frame(request: Request, ref: dict[str, str]) -> Response:
    """Видео VK в чистом плеере AsoPlay: без интерфейса VK и без рекламных скриптов обёртки. Кадр — попытка вида vk в
    окне самопроверки: поток найден — успех; сбой сети и 5xx встраивания — неудача; 4xx, Refused и «Видео
    недоступно» — не в счёт (сбой video.getEmbed ловят пробы)."""
    address = f"vk:{ref['oid']}_{ref['id']}"
    try:
        master = await vk_master(ref)
    except httpx.HTTPError as exc:
        log.info("vk embed unavailable: %s", type(exc).__name__)
        selfcheck_window.attempt("player:vk", selfcheck_window.by_error(exc), address)
        return _cvh_error_frame("Видео не загрузилось", "load_failed")
    if not master:
        return _cvh_error_frame("Видео недоступно", "not_found")
    selfcheck_window.attempt("player:vk", True, address)
    sources = [{"label": "Auto", "url": master}]
    try:
        # К потоку — от его собственного адреса (base = master), не от страниц VK
        playlist = await player_client._send("GET", master,
                                             headers=_headers_for_upstream(request, master, master),
                                             timeout=httpx.Timeout(8.0))
        if playlist.status_code == 200:
            sources += _hls_quality_sources(master, _decode_text(playlist))
    except httpx.HTTPError:
        pass  # Auto всё равно играет адаптивный master-плейлист
    return _clean_video_frame(master, master, element_id="av-vk-video", sources=sources,
                              page_origins=_page_origins(request), library=frame_lib.asked(request))
