"""
Прокси плеера, часть: разметка другой озвучки Kodik той же серии (жалоба #25 (ii)) — /player/kodik-marks.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Страница спрашивает, когда у кадра нет своего опенинга (design/EDDAS/js/player/kodik-marks.js): ключ серии, адрес кадра
и длину серии d. Плохие key, d или url — 400; закрытой части нет — «unknown» сразу, Kodik не спрашиваем
(kodik_closed.ready). Документы — озвучки Kodik из видео под ключом серии oldyummy или yummy_anime, кроме открытой: по
адресу кадра сервер не ходит. Разметка — kodik_marks.find, длина — kodik_closed.length, выбор — kodik_choice.choose.
Кеш — по документу: хост, путь и параметры по порядку (серию задаёт query). С длиной — 24 ч, «none» — 6 ч, «unknown» не
хранится; до 2000 записей. На процесс — не больше 30 заполнений за скользящую минуту (сверх — «unknown») и 4
одновременно, одинаковые ждут одну задачу. Срок ответа — 20 с: не готовое — «unknown», начатое ляжет в кеш. Журнал —
строка INFO на запрос с документами, без адресов.
"""
from __future__ import annotations

import asyncio
import collections
import logging
import math
import re
import time
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx
from fastapi import HTTPException

from core.functions import player_hosts, sources
from core.modules.player import client as player_client, frame_lib, kodik_closed, kodik_marks
from core.modules.player.content import _decode_text
from core.modules.player.headers import upstream_headers
from core.modules.player.kodik_choice import choose

log = logging.getLogger("asoplay.player_proxy")

DOCS = 16                 # документов на запрос
DEADLINE = 20.0           # срок ответа, с
RATE, WINDOW = 30, 60.0   # заполнений за скользящую минуту на процесс
PARALLEL = 4              # заполнений одновременно
TTL = {"marked": 24 * 3600.0, "none": 6 * 3600.0}
LIMIT = 2000              # записей кеша
_KEY = re.compile(r"[0-9a-f]{32}")

now = time.monotonic  # часы кеша и предела (проверка подменяет)


class _State:
    """Кеш (документ → (до какого времени, запись)), идущие заполнения, начала заполнений за WINDOW и места."""

    def __init__(self) -> None:
        """Пусто; места — при первом заполнении, в цикле событий сервера."""
        self.cache: dict[str, tuple[float, Any]] = {}
        self.pending: dict[str, asyncio.Task] = {}
        self.started: collections.deque[float] = collections.deque()
        self.slots: asyncio.Semaphore | None = None


_state = _State()


async def answer(key: str, url: str, d: str) -> dict[str, Any]:
    """Ответ /player/kodik-marks: {state, opening, ending}; плохие key, d или url — 400, части нет — unknown."""
    videos, length = _videos(key), _length(d)
    if videos is None or length is None or len(url) > 2048:
        raise HTTPException(400, "bad kodik marks request")
    if not kodik_closed.ready():  # без закрытой части длины нет: Kodik не спрашиваем
        return {"state": "unknown", "opening": None, "ending": None}
    docs = _documents(videos, _path_query(_inner(url)))
    runs = [asyncio.ensure_future(_record(doc, address)) for doc, address in docs]
    done = (await asyncio.wait(runs, timeout=DEADLINE))[0] if runs else set()
    found = [run.result() if run in done else ("unknown", "late") for run in runs]
    for run in runs:
        run.cancel()  # заполнение под shield идёт дальше и ляжет в кеш
    result = choose(length, [record for record, _ in found])
    hows = collections.Counter(how for _, how in found)
    log.info("kodik marks: anime %s docs %d, cached %d, filled %d, unknown %d, state %s", sources.title_of(key),
             len(docs), hows["cached"], hows["filled"], sum(record == "unknown" for record, _ in found),
             result["state"])
    return result


def _videos(key: str) -> list | None:
    """Видео серии под ключом key — записи YummyAnime с iframe_url: dubs серии oldyummy или data серии yummy_anime
    (класс библиотеки, source_episodes.episode); ключ не из 32 hex, забытый или другого источника — None."""
    if not _KEY.fullmatch(key or ""):
        return None
    try:
        found = sources.get(key)
    except HTTPException:
        return None
    if isinstance(found, dict) and found.get("type") == "episode" and found.get("source") == "oldyummy":
        return list(found.get("dubs") or [])
    from anicli_api.source.yummy_anime import Episode  # библиотека грузится при первом вызове, как в source_episodes
    return list(found.data) if isinstance(found, Episode) and isinstance(found.data, list) else None


def _length(text: str) -> float | None:
    """d из запроса: конечное число от 60 с до 4 ч, иначе None."""
    try:
        value = float(text)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) and 60 <= value <= 14400 else None


def _inner(url: str) -> str:
    """Адрес кадра страницы без обёрток прокси: /player/frame?url=… — адрес внутри, /player/documents/<схема>/<хост>/…
    — путь после хоста с параметрами; иначе тот же адрес без метки p=1 (у Kodik — путь документа на нашем сайте)."""
    parts = urlsplit(url)
    if parts.path == "/player/frame":
        return dict(parse_qsl(parts.query)).get("url", "")
    if parts.path.startswith("/player/documents/"):
        rest = parts.path.split("/", 5)
        return "/" + (rest[5] if len(rest) > 5 else "") + ("?" + parts.query if parts.query else "")
    return urlunsplit(parts._replace(query=frame_lib.without_mark(parts.query)))  # p=1 — метка кадра (frame_lib)


def _path_query(url: str) -> str:
    """Путь документа и его параметры по порядку: так документ один, на каком бы хосте и в каком порядке параметров
    он ни был."""
    parts = urlsplit(url)
    return parts.path + "?" + urlencode(sorted(parse_qsl(parts.query, keep_blank_values=True)))


def _documents(videos: list, page: str) -> list[tuple[str, str]]:
    """Документы Kodik озвучек серии: (запись кеша — хост, путь и параметры по порядку; адрес), по одному на документ,
    без открытого на странице (page — его путь с параметрами), не больше DOCS."""
    found: dict[str, str] = {}
    for video in videos:
        address = str(video.get("iframe_url") or "") if isinstance(video, dict) else ""
        address = "https:" + address if address.startswith("//") else address
        if player_hosts.player_kind(address) != "kodik" or _path_query(address) == page:
            continue
        found.setdefault((urlsplit(address).hostname or "") + _path_query(address), address)
    return list(found.items())[:DOCS]


async def _record(doc: str, address: str) -> tuple[Any, str]:
    """Запись документа и откуда она: cached — из кеша, filled — заполнение (новое или уже идущее), limit — предел
    заполнений за минуту («unknown»)."""
    held = _state.cache.get(doc)
    if held is not None and now() < held[0]:
        return held[1], "cached"
    task = _state.pending.get(doc)
    if task is None:
        if not _allowed():
            return "unknown", "limit"
        task = _state.pending[doc] = asyncio.create_task(_fill(doc, address))
        task.add_done_callback(lambda _: _state.pending.pop(doc, None))
    return await asyncio.shield(task), "filled"


def _allowed() -> bool:
    """Можно ли начать заполнение: за скользящую минуту их меньше RATE; да — начало записано."""
    moment, started = now(), _state.started
    while started and moment - started[0] >= WINDOW:
        started.popleft()
    if len(started) >= RATE:
        return False
    started.append(moment)
    return True


async def _fill(doc: str, address: str) -> Any:
    """Заполнение записи документа, не больше PARALLEL одновременно; известная запись — в кеш, любой сбой —
    «unknown»."""
    if _state.slots is None:
        _state.slots = asyncio.Semaphore(PARALLEL)
    try:
        async with _state.slots:
            record = await _read(address)
    except Exception as exc:  # noqa: BLE001 — сбой одного документа не роняет ответ
        log.warning("kodik marks: a document failed: %s", type(exc).__name__)
        return "unknown"
    if record != "unknown":
        _state.cache.pop(doc, None)
        _state.cache[doc] = (now() + TTL["none" if record == "none" else "marked"], record)
        while len(_state.cache) > LIMIT:
            del _state.cache[next(iter(_state.cache))]
    return record


async def _read(address: str) -> Any:
    """Документ озвучки: разметка опенинга или эндинга — с длиной серии у озвучки ({opening, ending, duration}); без
    разметки — «none»; документ не взялся или длины нет — «unknown». Документ — клиентом плеера, как кадр зрителя."""
    try:
        document = await player_client._send("GET", address,
                                             headers=upstream_headers((), address, address, document=True))
    except httpx.HTTPError:  # в том числе отказ списка хостов (http_public.Refused)
        return "unknown"
    if document.status_code != 200:
        return "unknown"
    html = _decode_text(document)
    marks = kodik_marks.find(html)
    if not marks or not (marks["opening"] or marks["ending"]):
        return "none"
    length = await kodik_closed.length(str(document.url), html)  # адрес документа после переходов
    return {"opening": marks["opening"], "ending": marks["ending"], "duration": length} if length else "unknown"
