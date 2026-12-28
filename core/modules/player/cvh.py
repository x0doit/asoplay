"""
Прокси плеера, часть: CVH.

Автор: Чепела Даниэль Максимович.

Кадр CVH с сайта Yummy — в чистом кадре: плейлист по anime_id, запись серии и озвучки, адреса видео. Тот же запрос
плейлиста (fetch_playlist) и тот же разбор адреса кадра (_cvh_params) берёт выбор плеера озвучки (cvh_check.py).
Оба запроса к API CVH — от нашей страницы тайтла (api_headers): Origin — наш сайт, Referer — страница тайтла;
чужой страницы в заголовках нет (решение 01.12, куратор 15.12). Плейлист и адреса видео (fetch_video) — без
запроса зрителя: теми же функциями идёт проба самопроверки. Кадр — попытка вида cvh в окне самопроверки: собран —
успех; сбой сети, 5xx и разбор — неудача; 4xx, Refused и «Видео не найдено» — не в счёт.
"""
from __future__ import annotations

import json
import logging
import re
from urllib.parse import parse_qs, quote, urlparse

import httpx
from fastapi import Request
from fastapi.responses import Response

from core.classes import http
from core.config.config import SITE_URL
from core.functions import source_episodes
from core.functions.selfcheck import window as selfcheck_window
from core.modules.player import client as player_client, frame_lib
from core.modules.player.ads import _strip_cvh_ads
from core.modules.player.frame import _clean_video_frame, _cvh_error_frame
from core.modules.player.headers import _page_origins

log = logging.getLogger("asoplay.player_proxy")

# Сбой сети или статус ошибки у API CVH (оба запроса — к этому хосту) — строкой INFO без трассы, не чаще раза в минуту
# на хост: 403 на каждый кадр 28.11 иначе растил журнал трассами. Разбор ответа (не JSON, кодировка) — ERROR, как был
_CVH_API_HOST = "plapi.cdnvideohub.com"
_log_playlist_failure = player_client._RefusalLog("cvh playlist failed for")
_log_video_failure = player_client._RefusalLog("cvh video source failed for")


def _is_cvh_iframe_url(url: str) -> bool:
    """Кадр CVH на сайте Yummy (…/iframeCVH.html)."""
    try:
        parsed = urlparse(url)
    except Exception:
        return False
    return parsed.netloc.lower().endswith("yummyani.me") and parsed.path.endswith("/iframeCVH.html")


def _cvh_params(iframe_url: str) -> tuple[str, str, int]:
    """Из адреса кадра CVH: anime_id, код озвучки (dubbing_code) и номер серии; серии нет или не число — 1."""
    params = parse_qs(urlparse(iframe_url).query)
    anime_id = (params.get("anime_id") or [""])[0].strip()
    voice_code = (params.get("dubbing_code") or [""])[0].strip()
    try:
        episode = int((params.get("episode") or ["1"])[0] or 1)
    except ValueError:
        episode = 1
    return anime_id, voice_code, episode


def _network_reason(exc: BaseException) -> str:
    """Тип сетевой ошибки и код ответа, если он есть (raise_for_status): «HTTPStatusError, HTTP 403»."""
    if isinstance(exc, httpx.HTTPStatusError):
        return f"{type(exc).__name__}, HTTP {exc.response.status_code}"
    return type(exc).__name__


def _cvh_item_episode(item: dict) -> int:
    """Номер серии записи плейлиста CVH; нет его (у фильма), не число или дробный («1168.5») — 0: номера серий
    только целые, как везде (source_episodes.episode_number), иначе 1168.5 совпал бы с настоящей 1168."""
    return source_episodes.episode_number(item.get("episode")) or 0


def _pick_cvh_item(items: list[dict], episode: int, voice_code: str) -> dict | None:
    """Запись плейлиста CVH для серии и озвучки; нет такой озвучки — первая запись серии, нет серии — первая вообще."""
    def norm(value: str) -> str:
        """Название в нижнем регистре, пробелы схлопнуты."""
        return re.sub(r"\s+", " ", (value or "").strip().lower())

    episode_items = [item for item in items if _cvh_item_episode(item) == episode] or items
    if voice_code:
        wanted = norm(voice_code)
        for item in episode_items:
            if norm(str(item.get("voiceStudio") or "")) == wanted:
                return item
    return episode_items[0] if episode_items else None


def _cvh_video_sources(data: dict) -> list[dict[str, str]]:
    """Качества видео CVH от 1080p вниз, без повторов; нет MP4 — один HLS или DASH как Auto."""
    sources = data.get("sources") if isinstance(data, dict) else {}
    if not isinstance(sources, dict):
        return []
    variants = (
        ("mpegFullHdUrl", "1080p"),
        ("mpegHighUrl", "720p"),
        ("mpegMediumUrl", "480p"),
        ("mpegLowUrl", "360p"),
        ("mpegLowestUrl", "240p"),
        ("mpegTinyUrl", "144p"),
    )
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for key, label in variants:
        value = sources.get(key)
        if not isinstance(value, str) or not value.startswith("http") or value in seen:
            continue
        seen.add(value)
        out.append({"label": label, "url": value})
    if not out:
        for key in ("hlsUrl", "dashUrl"):
            value = sources.get(key)
            if isinstance(value, str) and value.startswith("http") and value not in seen:
                out.append({"label": "Auto", "url": value})
                break
    return out


def api_headers(anime_id: str) -> dict[str, str]:
    """Заголовки запросов к API CVH — от нашей страницы тайтла: Origin — наш сайт (SITE_URL из настроек), Referer —
    страница тайтла {SITE_URL}/anime/{anime_id} (anime_id CVH — номер MAL). Ими — плейлист (fetch_playlist, через
    него и cvh_check) и адреса видео."""
    return {"Origin": SITE_URL, "Referer": f"{SITE_URL}/anime/{quote(anime_id)}", "Accept": "application/json"}


async def fetch_playlist(anime_id: str) -> list:
    """Записи плейлиста CVH по anime_id — от нашей страницы тайтла (api_headers). 204 и ответ без списка items —
    пусто; сбой сети, статус ошибки и не JSON — исключение (сеть и статус — из http.NETWORK_ERRORS, разбор —
    ValueError и другие; кадр ловит любое)."""
    playlist_url = f"https://plapi.cdnvideohub.com/api/v1/player/sv/playlist?pub=745&aggr=mali&id={quote(anime_id)}"
    playlist_resp = await player_client._send("GET", playlist_url, headers=api_headers(anime_id))
    if playlist_resp.status_code == 204:
        return []
    playlist_resp.raise_for_status()
    playlist = json.loads(_strip_cvh_ads(
        playlist_resp.content,
        playlist_resp.headers.get("content-type", "application/json"),
        playlist_url,
    ).decode("utf-8"))
    items = playlist.get("items") if isinstance(playlist, dict) else []
    return items if isinstance(items, list) else []


def _video_url(vk_id: str) -> str:
    """Адрес API с адресами видео записи плейлиста CVH по её vkId."""
    return f"https://plapi.cdnvideohub.com/api/v1/player/sv/video/{quote(vk_id)}"


async def fetch_video(anime_id: str, vk_id: str) -> object:
    """Адреса видео записи плейлиста по её vkId — от нашей страницы тайтла (api_headers), как плейлист. Сбой сети и
    статус ошибки — исключение (http.NETWORK_ERRORS), не JSON — ValueError."""
    # С 28.11.2026 (около 23:16 UTC) API видео CVH отвечает 403 {"error":"forbidden"} на Origin самого плеера
    # (player.cdnvideohub.com), а Origin нашего сайта принимает (15.12) — те же заголовки, что у плейлиста
    video_resp = await player_client._send("GET", _video_url(vk_id), headers=api_headers(anime_id))
    video_resp.raise_for_status()
    return video_resp.json()


async def _cvh_frame(request: Request, iframe_url: str) -> Response:
    """CVH в чистом кадре: плейлист по anime_id (fetch_playlist), запись серии и озвучки, затем адреса видео по vkId;
    сбой — кадр с сообщением."""
    anime_id, voice_code, episode = _cvh_params(iframe_url)
    if not anime_id:
        return _cvh_error_frame("Видео не найдено", "not_found")

    address = f"cvh:{anime_id}"
    try:
        items = await fetch_playlist(anime_id)
    except http.NETWORK_ERRORS as exc:  # сеть и статус ошибки — строка без трассы, с пределом на хост
        _log_playlist_failure(_CVH_API_HOST, _network_reason(exc))
        selfcheck_window.attempt("player:cvh", selfcheck_window.by_error(exc), address)
        return _cvh_error_frame("Видео не загрузилось", "load_failed")
    except Exception:  # не JSON, чужая кодировка — «не загрузилось», а не 500; отмена проходит
        log.exception("cvh playlist failed")
        selfcheck_window.attempt("player:cvh", False, address)
        return _cvh_error_frame("Видео не загрузилось", "load_failed")

    item = _pick_cvh_item(items, episode, voice_code)
    vk_id = str((item or {}).get("vkId") or "").strip()
    if not vk_id:
        return _cvh_error_frame("Видео не найдено", "not_found")

    try:
        video_data = await fetch_video(anime_id, vk_id)
    except http.NETWORK_ERRORS as exc:  # как у плейлиста: сеть и статус — строка без трассы
        _log_video_failure(_CVH_API_HOST, _network_reason(exc))
        selfcheck_window.attempt("player:cvh", selfcheck_window.by_error(exc), address)
        return _cvh_error_frame("Видео не загрузилось", "load_failed")
    except Exception:  # как у плейлиста: чужая кодировка в ответе — тоже «не загрузилось»
        log.exception("cvh video source failed")
        selfcheck_window.attempt("player:cvh", False, address)
        return _cvh_error_frame("Видео не загрузилось", "load_failed")

    source_items = _cvh_video_sources(video_data)
    if not source_items:
        return _cvh_error_frame("Видео не найдено", "not_found")

    selfcheck_window.attempt("player:cvh", True, address)
    poster_url = video_data.get("thumbUrl") if isinstance(video_data, dict) else ""
    return _clean_video_frame(
        source_items[0]["url"],
        _video_url(vk_id),
        poster_url,
        element_id="av-cvh-video",
        sources=source_items,
        page_origins=_page_origins(request),
        library=frame_lib.asked(request),
    )
