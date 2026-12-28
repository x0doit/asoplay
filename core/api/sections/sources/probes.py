"""
Раздел /src/…, часть: пробы самопроверки источников (П18) — без маршрутов и без запроса зрителя; зовёт core.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Проба тайтла — путь зрителя теми же функциями и маршрутами (source_routing.routed: напрямую, потом через мост), но
мимо source_health и окна зрителей и без ключей найденного (sources.put): поиск по названию (тот же номер MAL — вперёд,
иначе первый) → серии → озвучки первой серии → видео первой озвучки; у oldyummy — поиск и все видео тайтла. Тайтл
прошёл — видео есть; пусто на любом шаге — неудача (у oldyummy пусто и ответ поиска не 200, и 404 на видео; другой
ответ на видео не 200 — неудача с его кодом). unknown у источников нет: шаги и разбор — общие со зрителями. Кадр
(gives_frames) — у озвучки страница плеера, как в /src/videos (media._player_page). Срок — 20 с на тайтл.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any, Callable

import httpx

from core.api.sections.sources.media import _player_page
from core.functions import source_episodes, source_health, source_routing as routing, sources
from core.functions.selfcheck.model import Probe, TitleProbe
from core.functions.selfcheck.titles import Title

TIMEOUT = 20.0


class Empty(Exception):
    """Шаг источника ответил пусто."""


# Сбои с понятным текстом без адресов: их текст — причина в панели
_TOLD = (Empty, source_health.SourceDown, source_health.SourceRefused, source_health.SourceEmpty)


async def probe(source: str, titles: tuple[Title, ...]) -> Probe:
    """Проба источника по тайтлам, все разом. Кадры — если они есть у любого прошедшего тайтла; не прошёл ни один —
    не известно (frames None: отметка источника не меняется)."""
    found = await asyncio.gather(*(_title(source, title) for title in titles))
    frames = [has for _result, has in found if has is not None]
    return Probe(tuple(result for result, _has in found), frames=any(frames) if frames else None)


async def _title(source: str, title: Title) -> tuple[TitleProbe, bool | None]:
    """Проба одного тайтла: исход с причиной и временем и есть ли кадр (не прошёл — None)."""
    started = time.monotonic()
    step = _native if source in sources.NATIVE_SOURCES else _scraper
    frames: bool | None = None
    try:
        frames = await routing.routed(source, "selfcheck", lambda route: step(source, title, route), TIMEOUT)
        result, status = "ok", ""
    except routing.RoutesFailed as failed:
        result, status = "fail", _reason(failed.last) if failed.last else "timeout"
    except Exception as exc:  # шаги и разбор — общие со зрителями: любой сбой — неудача тайтла
        result, status = "fail", _reason(exc)
    return TitleProbe(title.mal_id, result, status[:60], int((time.monotonic() - started) * 1000)), frames


def _reason(exc: BaseException) -> str:
    """Причина неудачи коротко, без адресов: код ответа, текст пустого шага или имя ошибки."""
    if isinstance(exc, httpx.HTTPStatusError):
        return str(exc.response.status_code)
    return str(exc) if isinstance(exc, _TOLD) else type(exc).__name__


def _pick(found: list, mal_of: Callable[[Any], Any], mal_id: int) -> Any:
    """Тайтл поиска с тем же номером MAL, иначе первый; поиск пуст — Empty."""
    def same(item: Any) -> bool:
        """Номер MAL найденного совпал с номером тайтла пробы."""
        try:
            return int(mal_of(item)) == mal_id
        except (TypeError, ValueError):
            return False

    if not found:
        raise Empty("search empty")
    return next((item for item in found if same(item)), found[0])


def _scraper_mal(result: Any) -> Any:
    """Номер MAL у результата поиска скрейпера, как в /src/search: remote_ids в его данных; нет — None."""
    data = getattr(result, "data", None)
    ids = data.get("remote_ids") if isinstance(data, dict) else None
    return (ids.get("myanimelist_id") or ids.get("mal_id")) if isinstance(ids, dict) else None


async def _native(source: str, title: Title, route: str) -> bool:
    """oldyummy: поиск, тайтл с тем же номером MAL (иначе первый) и все его видео; кадр — адрес кадра у видео."""
    client = routing.native(source, route)
    found = _pick(await client.search(title.name), lambda item: item.get("mal_id"), title.mal_id)
    videos = await client.videos(found["id"])
    if not videos:
        raise Empty("videos empty")
    urls = [video.get("iframe_url") or "" for video in videos]
    return any(_player_page("https:" + url if url.startswith("//") else url) for url in urls)


async def _scraper(source: str, title: Title, route: str) -> bool:
    """Скрейпер anicli-api: поиск → тайтл → серии (у yummy_anime — поштучно, source_episodes) → озвучки первой серии;
    кадр — страница плеера у любой озвучки, без кадра — видео первой озвучки не пусты."""
    found = _pick(await sources.call(_method(routing.extractor(source, route), "search"), title.name),
                  _scraper_mal, title.mal_id)
    anime = await sources.call(_method(found, "get_anime"))
    if anime is None:
        raise Empty("no anime")
    if source == "yummy_anime":
        episodes = await source_episodes.yummy_anime(anime)
    else:
        episodes = await sources.call(_method(anime, "get_episodes"))
    if not episodes:
        raise Empty("episodes empty")
    dubs = await sources.call(_method(episodes[0], "get_sources"))
    if not dubs:
        raise Empty("dubs empty")
    if any(_player_page(getattr(dub, "url", None) or "") for dub in dubs):
        return True
    if not await sources.call(_method(dubs[0], "get_videos")):
        raise Empty("videos empty")
    return False


def _method(obj: Any, name: str) -> Callable:
    """Асинхронный вариант шага скрейпера (a_<name>), нет его — обычный: sources.call уведёт его в поток."""
    return getattr(obj, f"a_{name}", None) or getattr(obj, name)
