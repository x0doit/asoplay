"""
Пропуск опенинга, фоновая задача: звук серии Kodik — список HLS самого малого качества, куски окон.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Адреса списков по качествам даёт закрытая часть Kodik прямо перед закачкой — через её загрузчик
(core/modules/player/kodik_closed.py, stream: только годные адреса Kodik). Части нет — Unavailable: Kodik в очереди
стоит до перезапуска; часть не дала ссылок — Failed. Список кусков качается с пределом размера, куски окна — подряд в
файл окна на диске, ffmpeg читает его. Referer и Origin — плеер Kodik, как у его кадра в браузере (так шёл прототип
шага 1).
"""
from __future__ import annotations

import asyncio
import time
from pathlib import Path
from urllib.parse import urlsplit

from core.functions.skip import hls
from core.functions.skip_store import Prints
from core.modules.player import kodik_closed
from core.modules.player.headers import upstream_headers
from core.modules.skip import audio, net

PLAYLIST_MAX = 2 << 20  # байт списка кусков: у серии около 12 КБ
SEGMENT_MAX = 8 << 20   # байт одного куска
PART_LIMIT = 240.0      # с на куски одного окна


async def prints(iframe_url: str, budget: net.Budget, folder: Path) -> Prints:
    """Отпечатки серии Kodik по адресу кадра записи источника."""
    if not kodik_closed.ready():
        raise net.Unavailable()
    address = "https:" + iframe_url if iframe_url.startswith("//") else iframe_url
    found = await kodik_closed.stream(address)
    if not found:
        raise net.Failed("no kodik stream")
    qualities = found["qualities"]
    page = f"https://{urlsplit(address).netloc}/"
    url = qualities[min(qualities)]
    body, final = await net.fetch(url, upstream_headers((), url, page), budget, cap=PLAYLIST_MAX)
    segs = await asyncio.to_thread(hls.segments, body.decode("utf-8", "replace"), final)
    win = await asyncio.to_thread(hls.windows, segs)
    head = await _window(win.head, page, budget, folder, "head")
    tail = await _window(win.tail, page, budget, folder, "tail") if win.tail else None
    tail_ms = round(win.tail_start * 1000) if tail is not None and win.tail_start is not None else None
    return Prints(round(win.duration * 1000), head, round(win.head_s * 1000), tail, tail_ms)


async def _window(segs: list[hls.Segment], page: str, budget: net.Budget, folder: Path, name: str) -> bytes:
    """Куски окна подряд в файл name.ts и его отпечаток; page — Referer и Origin."""
    path = folder / f"{name}.ts"
    deadline = time.monotonic() + PART_LIMIT
    with path.open("wb") as sink:
        for seg in segs:
            await net.fetch(seg.url, upstream_headers((), seg.url, page), budget, cap=SEGMENT_MAX, sink=sink,
                            deadline=deadline)
    return await audio.fingerprint(path, folder / f"{name}.fp")
