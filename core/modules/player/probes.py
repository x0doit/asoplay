"""
Прокси плеера, часть: пробы самопроверки (П18) — Kodik, CVH и VK, без запроса зрителя.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Проба тайтла — шаги зрителя теми же функциями: клиент плеера (client._send) мимо players_off и окна зрителей,
заголовки — upstream_headers без заголовков зрителя. Kodik: документ кадра → параметры /ftor (подписи urlParams,
type, hash, id) → POST /ftor → 200 и ссылки. CVH: плейлист по номеру MAL (aggr=mali) → запись серии 1 → адреса видео.
VK: поток (hosts.vk_master) → мастер → 200 и список качеств. unknown — где разбор свой у пробы (параметры, 4xx и
ответ /ftor) и где проба не начала: кадра нет в списке видео источника, хост не из списка прокси (Refused), ошибка самой
пробы (трасса — в журнал). Кадр Kodik и VK — из списка видео oldyummy по тайтлу (поиск по названию, тот же номер MAL);
список держится 6 ч, сбой — нет. Срок — 20 с на шаги тайтла и до 10 с на список.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from urllib.parse import urlsplit

import httpx

from core.classes import http_public
from core.functions import player_hosts, source_routing as routing
from core.functions.selfcheck.model import Probe, TitleProbe
from core.functions.selfcheck.titles import Title
from core.modules.player import client as player_client, cvh, hosts, kodik_closed
from core.modules.player.content import _decode_text
from core.modules.player.headers import upstream_headers

log = logging.getLogger("asoplay.selfcheck")

TIMEOUT = 20.0
LIST_TTL = 6 * 3600
_LISTS: dict[int, tuple[float, list[dict]]] = {}  # номер MAL → (когда взят, список видео oldyummy)
_URL_PARAMS = re.compile(r"urlParams\s*=\s*'(\{.*?\})'", re.S)
_VIDEO_INFO = {name: re.compile(rf"\.{name}\s*=\s*'([^']+)'") for name in ("type", "hash", "id")}
_SCRIPTS = re.compile(r"<script[^>]*>(.*?)</script>", re.S | re.I)
_SIGNED = ("d", "d_sign", "pd", "pd_sign", "ref", "ref_sign")
_FAILS = (httpx.HTTPError, OSError, asyncio.TimeoutError, TimeoutError, ValueError)


class Fail(Exception):
    """Шаг ответил, но пусто: плейлиста, потока или ссылок нет."""


class Unknown(Exception):
    """Проба не начала или не разобрала свой шаг: в счёт не идёт."""


async def probe(kind: str, titles: tuple[Title, ...]) -> Probe:
    """Проба вида по тайтлам, все разом; кадры у плееров есть всегда — frames не задаётся."""
    found = Probe(tuple(await asyncio.gather(*(_title(kind, title) for title in titles))))
    if kind == "kodik" and (said := await kodik_closed.round_line()):  # строка о закрытой части при смене, без адресов
        log.info("selfcheck: kodik_stream %s", said)
    return found


async def _title(kind: str, title: Title) -> TitleProbe:
    """Проба одного тайтла: исход, код последнего ответа или причина, время в мс."""
    started = time.monotonic()
    try:
        target = str(title.mal_id) if kind == "cvh" else await _frame(title, kind)
        status = await asyncio.wait_for(_STEPS[kind](target), TIMEOUT)
        result = "ok"
    except Unknown as exc:
        result, status = "unknown", str(exc)
    except http_public.Refused:
        result, status = "unknown", "Refused"
    except (Fail, *_FAILS) as exc:
        result, status = "fail", _reason(exc)
    except Exception as exc:  # ошибка самой пробы, а не плеера: в счёт не идёт
        log.exception("selfcheck probe %s %s failed", kind, title.mal_id)
        result, status = "unknown", type(exc).__name__
    return TitleProbe(title.mal_id, result, status[:60], int((time.monotonic() - started) * 1000))


def _reason(exc: BaseException) -> str:
    """Причина неудачи коротко, без адресов: код ответа, текст своей неудачи или имя ошибки."""
    if isinstance(exc, httpx.HTTPStatusError):
        return str(exc.response.status_code)
    return str(exc) if isinstance(exc, Fail) else type(exc).__name__


async def _frame(title: Title, kind: str) -> str:
    """Адрес кадра вида у тайтла — первый по номеру серии в списке видео источника; нет его — Unknown."""
    def number(video: dict) -> int:
        """Номер серии видео; не число — в конец."""
        try:
            return int(video.get("number"))
        except (TypeError, ValueError):
            return 1 << 30

    for video in sorted(await _videos(title), key=number):
        url = video.get("iframe_url") or ""
        url = "https:" + url if url.startswith("//") else url
        if player_hosts.player_kind(url) == kind:
            return url
    raise Unknown(f"no {kind} frame in the source list")


async def _videos(title: Title) -> list[dict]:
    """Список видео тайтла у oldyummy: поиск по названию, тайтл с тем же номером MAL, его видео — тем же маршрутом, что
    у зрителей, мимо source_health и окна. Держится LIST_TTL; сбой и пусто — Unknown, не держатся."""
    kept = _LISTS.get(title.mal_id)
    if kept and time.monotonic() - kept[0] < LIST_TTL:
        return kept[1]

    async def run(route: str) -> list[dict]:
        """Поиск и видео тайтла по маршруту route."""
        client = routing.native("oldyummy", route)
        found = [item for item in await client.search(title.name) if item.get("mal_id") == title.mal_id]
        return await client.videos(found[0]["id"]) if found else []

    try:
        videos = await routing.routed("oldyummy", "selfcheck frames", run, TIMEOUT / 2)
    except Exception as exc:  # список не дал источник, а не плеер: проба вида не начала
        raise Unknown(f"source list: {type(exc).__name__}") from exc
    if not videos:
        raise Unknown("source list empty")
    _LISTS[title.mal_id] = (time.monotonic(), videos)
    return videos


def ftor_params(html: str) -> dict[str, str] | None:
    """Параметры POST /ftor из документа Kodik, как их шлёт его скрипт: подписанные поля urlParams, type, hash и id
    видео — из одного скрипта страницы, где есть все три; чего-то нет — None (Kodik сменил страницу, а зрители
    смотрят: их /ftor шлёт скрипт Kodik)."""
    found = _URL_PARAMS.search(html)
    try:
        signed = json.loads(found.group(1)) if found else None
    except ValueError:
        signed = None
    video = next((fields for fields in ({name: rx.search(body) for name, rx in _VIDEO_INFO.items()}
                                        for body in _SCRIPTS.findall(html)) if None not in fields.values()), None)
    if not isinstance(signed, dict) or video is None:
        return None
    if any(not isinstance(signed.get(key), str) or not signed[key] for key in ("d", "d_sign", "pd", "pd_sign")):
        return None
    params = {key: str(signed.get(key) or "") for key in _SIGNED}
    params.update({name: match.group(1) for name, match in video.items()})
    params.update(bad_user="true", cdn_is_working="true")
    return params


async def _kodik(url: str) -> str:
    """Документ Kodik и его /ftor: 200 и ссылки — код ответа /ftor."""
    document = await player_client._send("GET", url, headers=upstream_headers((), url, url, document=True))
    if document.status_code != 200:
        raise Fail(str(document.status_code))
    params = ftor_params(kodik_closed.seen(str(document.url), _decode_text(document)))
    if params is None:
        raise Unknown("no /ftor params in the document")
    parts = urlsplit(str(document.url))
    ftor = f"{parts.scheme}://{parts.netloc}/ftor"
    answer = await player_client._send("POST", ftor, data=params, headers=upstream_headers((), ftor, url))
    if answer.status_code != 200:  # 4xx — адрес и поля /ftor собрала проба (её разбор), 5xx — ответ самого Kodik
        raise (Unknown if 400 <= answer.status_code < 500 else Fail)(f"ftor {answer.status_code}")
    try:
        links = answer.json().get("links")
    except (ValueError, AttributeError):
        links = None
    if not isinstance(links, dict):
        raise Unknown("ftor answer not parsed")
    if not any(isinstance(found, list) and found for found in links.values()):
        raise Fail("ftor without links")
    return "200"


async def _cvh(anime_id: str) -> str:
    """Плейлист CVH по номеру MAL, запись серии 1 и адреса её видео — те же функции, что у кадра зрителя."""
    items = await cvh.fetch_playlist(anime_id)
    if not items:  # 204 у пробного тайтла — неудача тайтла
        raise Fail("playlist empty")
    vk_id = str((cvh._pick_cvh_item(items, 1, "") or {}).get("vkId") or "").strip()
    if not vk_id:
        raise Fail("no vkId")
    if not cvh._cvh_video_sources(await cvh.fetch_video(anime_id, vk_id)):
        raise Fail("no video")
    return "200"


async def _vk(url: str) -> str:
    """Поток VK из кадра списка источника (hosts.vk_master) и его мастер со списком качеств."""
    ref = player_hosts.vk_video_ref(url)
    if ref is None:
        raise Unknown("no VK ref in the frame")
    master = await hosts.vk_master(ref)
    if not master:
        raise Fail("no stream")
    answer = await player_client._send("GET", master, headers=upstream_headers((), master, master),
                                       timeout=httpx.Timeout(8.0))
    if answer.status_code != 200:
        raise Fail(str(answer.status_code))
    if not hosts._hls_quality_sources(master, _decode_text(answer)):
        raise Fail("no qualities")
    return "200"


_STEPS = {"kodik": _kodik, "cvh": _cvh, "vk": _vk}
