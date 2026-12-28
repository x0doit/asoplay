"""
Пропуск опенинга, фоновая задача: звук серии CVH — самое малое MP4, только байты звука окон по таблицам moov.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запись плейлиста CVH — строго своей серии и своей озвучки: кадр плеера при промахе берёт первую запись
(core/modules/player/cvh.py, _pick_cvh_item), а здесь так нельзя — края были бы от другого видео. Адреса видео — те же,
что у кадра; из них последнее MP4 — самое малое. Порядок — как в core/functions/skip/mp4.py: длина файла, верхние
боксы, диапазоны звука окон в файл полной длины на диске (остальное пусто), ffmpeg с диска: начало — -t длины окна
начала, конец — -ss начала окна конца.
"""
from __future__ import annotations

import asyncio
import re
import time
from pathlib import Path
from typing import Any

from core.functions.skip import mp4
from core.functions.skip_store import Prints
from core.modules.player import cvh
from core.modules.player.headers import upstream_headers
from core.modules.skip import audio, net

BOXES = 16          # верхних боксов не больше
BOX_MAX = 8 << 20   # байт бокса, кроме mdat: moov с таблицами сэмплов
PART_LIMIT = 240.0  # с на один диапазон
FILE_MAX = 8 << 30  # байт файла по Content-Range: больше — ответ не тот


async def prints(iframe_url: str, budget: net.Budget, folder: Path) -> Prints:
    """Отпечатки серии CVH по адресу кадра записи источника (в нём номер MAL, озвучка и серия)."""
    anime_id, voice, episode = cvh._cvh_params(iframe_url)
    if not anime_id or not voice:
        raise net.Missing("no CVH title or voice")
    item = _pick(await net.call(cvh.fetch_playlist(anime_id)), episode, voice)
    if item is None:
        raise net.Missing("no such episode and voice at CVH")
    files = [s["url"] for s in cvh._cvh_video_sources(await net.call(cvh.fetch_video(anime_id, str(item["vkId"]))))
             if s["label"] != "Auto"]
    if not files:
        raise net.Missing("no MP4 at CVH")
    url = files[-1]
    headers = upstream_headers((), url, None, document=True)
    total = await net.size(url, headers)
    if total > FILE_MAX:
        raise ValueError("MP4 over its limit")
    boxes, moov, data_at = await _layout(url, total, headers, budget)
    plan = await asyncio.to_thread(mp4.windows, moov, data_at)
    path = folder / "episode.mp4"
    await asyncio.to_thread(_blank, path, total, boxes)
    with path.open("r+b") as sink:
        for lo, hi in plan.ranges:
            sink.seek(lo)
            await net.fetch(url, {**headers, "Range": f"bytes={lo}-{hi - 1}"}, budget, cap=hi - lo, want=206,
                            sink=sink, deadline=time.monotonic() + PART_LIMIT)
    head = await audio.fingerprint(path, folder / "head.fp", "-t", f"{plan.head_s:.3f}")
    tail = await audio.fingerprint(path, folder / "tail.fp", "-ss", f"{plan.tail_start:.3f}")
    return Prints(round(plan.duration * 1000), head, round(plan.head_s * 1000), tail, round(plan.tail_start * 1000))


def _norm(value: str) -> str:
    """Имя озвучки CVH для сравнения: строчными, пробелы схлопнуты (как у кадра)."""
    return re.sub(r"\s+", " ", value.strip().lower())


def _pick(items: list, episode: int, voice: str) -> dict[str, Any] | None:
    """Запись плейлиста ровно этой серии и озвучки с vkId; нет такой — None (без подмены)."""
    want = _norm(voice)
    return next((item for item in items if isinstance(item, dict) and item.get("vkId")
                 and cvh._cvh_item_episode(item) == episode and _norm(str(item.get("voiceStudio") or "")) == want),
                None)


async def _layout(url: str, total: int, headers: dict[str, str],
                  budget: net.Budget) -> tuple[list[tuple[int, bytes]], bytes, int]:
    """Верхние боксы файла: ([(смещение, бокс целиком или заголовок mdat)], moov без заголовка, начало данных mdat).
    Бокс больше BOX_MAX, больше BOXES боксов без moov и mdat — ValueError (файл не такой, как нужно)."""
    boxes: list[tuple[int, bytes]] = []
    moov, data_at, pos = b"", 0, 0
    while pos < total and len(boxes) < BOXES:
        head, _ = await net.fetch(url, {**headers, "Range": f"bytes={pos}-{min(pos + 16, total) - 1}"}, budget,
                                  cap=16, want=206)
        kind, size, hlen = await asyncio.to_thread(mp4.box_header, head, pos, total)
        if kind == b"mdat":
            boxes.append((pos, head[:hlen]))
            data_at = pos + hlen
        else:
            if size > BOX_MAX:
                raise ValueError("MP4 box over its limit")
            body, _ = await net.fetch(url, {**headers, "Range": f"bytes={pos}-{pos + size - 1}"}, budget, cap=size,
                                      want=206)
            boxes.append((pos, body))
            if kind == b"moov":
                moov = body[hlen:]
        pos += size
    if not moov or not data_at:
        raise ValueError("no moov or mdat")
    return boxes, moov, data_at


def _blank(path: Path, total: int, boxes: list[tuple[int, bytes]]) -> None:
    """Файл полной длины: верхние боксы на своих местах, остальное пусто (на Linux — дыры, места не занимают)."""
    with path.open("wb") as out:
        out.truncate(total)
        for at, body in boxes:
            out.seek(at)
            out.write(body)
