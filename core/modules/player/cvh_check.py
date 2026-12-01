"""
Прокси плеера, часть: сыграет ли кадр CVH серию — для выбора плеера озвучки.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Кадр CVH (cvh.py) берёт плейлист по anime_id и запись серии; записи с vkId нет — кадр «Видео не найдено». Озвучки
и видео (/src/dubs, /src/videos — core/api/sections/sources/media.py) спрашивают об этом заранее: CVH без видео
серии уступает следующему плееру озвучки. Плейлист — тот же запрос, что у кадра (cvh.fetch_playlist), один на
anime_id и не дольше CHECK_TIMEOUT секунд; ответ помнится TTL секунд, отказ — REFUSAL_TTL, одинаковые запросы в полёте
ждут один. Сам кадр плейлист не помнит и ждёт его, как прежде.
"""
from __future__ import annotations

import asyncio
import logging
import time

from core.modules.player import cvh as player_cvh

log = logging.getLogger("asoplay.player_proxy")

CHECK_TIMEOUT = 3.0  # плейлист для выбора плеера — не дольше
TTL = 600.0  # ответ плейлиста (200, 204) — на 10 минут
REFUSAL_TTL = 90.0  # отказ — на 90 с: один сбой CVH не прячет надолго озвучки, у которых есть только он
LIMIT = 256  # тайтлов в памяти: больше — сначала забываются истёкшие, затем старейшие
_FIELDS = ("episode", "voiceStudio", "vkId")  # что из записи нужно выбору записи (cvh._pick_cvh_item)
_seen: dict[str, tuple[float, list[dict] | None]] = {}  # anime_id → (помнить до, записи; None — отказ)
_flight: dict[str, asyncio.Future] = {}  # anime_id → запрос плейлиста в полёте
_clock = time.monotonic  # часы памяти; проверки ставят свои


def is_cvh_frame(url: str) -> bool:
    """Кадр CVH на сайте Yummy — тот, что прокси плеера отдаёт кадру CVH (cvh._is_cvh_iframe_url); и адрес без
    схемы («//…», так их даёт old.yummyani.me)."""
    return player_cvh._is_cvh_iframe_url(url)


def episode_has_video(items: list[dict], episode: int, voice_code: str) -> bool:
    """Сыграет ли кадр CVH серию episode по записям плейлиста items: запись, которую он выберет (cvh._pick_cvh_item:
    голос voice_code, иначе первая запись серии), — с vkId. У сериала (у записей есть номера серий) нужны записи этой
    серии, иначе кадр взял бы чужую; у фильма номеров нет — выбор из всех записей, как у кадра."""
    numbered = [item for item in items if player_cvh._cvh_item_episode(item) > 0]
    pool = [item for item in numbered if player_cvh._cvh_item_episode(item) == episode] if numbered else items
    if not pool:
        return False
    item = player_cvh._pick_cvh_item(pool, episode, voice_code)
    return bool(str((item or {}).get("vkId") or "").strip())


def _remember(anime_id: str, items: list[dict] | None) -> None:
    """Записи плейлиста тайтла — в память на TTL секунд, отказ (None) — на REFUSAL_TTL; тайтлов уже LIMIT — забыть
    истёкшие, затем старейшие."""
    now = _clock()
    _seen.pop(anime_id, None)
    if len(_seen) >= LIMIT:
        for old in [key for key, (until, _items) in _seen.items() if until <= now]:
            del _seen[old]
        while len(_seen) >= LIMIT:
            del _seen[next(iter(_seen))]
    _seen[anime_id] = (now + (TTL if items is not None else REFUSAL_TTL), items)


async def _load(anime_id: str, iframe_url: str) -> list[dict] | None:
    """Плейлист для проверки — не дольше CHECK_TIMEOUT секунд, из записей только _FIELDS. Любой сбой (сеть, статус
    ошибки, не JSON, чужая кодировка в Content-Type, таймаут) — в журнал и отказ None, а не ошибка /src/dubs; отмена
    проходит. Ответ и отказ — в память (_remember)."""
    try:
        raw = await asyncio.wait_for(player_cvh.fetch_playlist(anime_id, iframe_url), CHECK_TIMEOUT)
        items = [{name: item.get(name) for name in _FIELDS} for item in raw if isinstance(item, dict)]
    except Exception as exc:  # CancelledError — не Exception, отмена проходит
        log.warning("cvh playlist check failed for anime_id %s: %s", anime_id, type(exc).__name__)
        items = None
    _remember(anime_id, items)
    return items


async def _playlist(anime_id: str, iframe_url: str) -> list[dict] | None:
    """Записи плейлиста тайтла: из памяти, пока она не истекла (_remember); иначе запрос (_load), и такие же запросы в
    это время ждут его. Отмена ожидающего запрос в полёте не отменяет."""
    hit = _seen.get(anime_id)
    if hit is not None and _clock() < hit[0]:
        return hit[1]
    task = _flight.get(anime_id)
    if task is None:
        task = asyncio.ensure_future(_load(anime_id, iframe_url))
        _flight[anime_id] = task
        task.add_done_callback(lambda done: _flight.pop(anime_id) if _flight.get(anime_id) is done else None)
    return await asyncio.shield(task)


async def has_video(iframe_url: str) -> bool:
    """Сыграет ли кадр CVH по адресу iframe_url свою серию: anime_id, озвучка и серия — из адреса, как у кадра
    (cvh._cvh_params); плейлист получен, и в нём запись серии с vkId (episode_has_video). Нет anime_id — нет.
    Адрес без схемы — с https, как его получит кадр (native_sources.native_videos)."""
    if iframe_url.startswith("//"):
        iframe_url = "https:" + iframe_url
    anime_id, voice_code, episode = player_cvh._cvh_params(iframe_url)
    if not anime_id:
        return False
    items = await _playlist(anime_id, iframe_url)
    return items is not None and episode_has_video(items, episode, voice_code)


async def first_playable(urls: list[str]) -> int | None:
    """Номер первого плеера в urls, который сыграет серию: кадр CVH — если в его плейлисте есть видео серии
    (has_video), любой другой — как есть; ни одного — None."""
    for number, url in enumerate(urls):
        if not is_cvh_frame(url) or await has_video(url):
            return number
    return None
