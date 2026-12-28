"""
Пропуск опенинга, фоновая задача: одна серия из очереди — звук окон, отпечатки, края группы около серии, кадр.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Звук — cvh_audio или kodik_audio по виду плеера группы, не больше EPISODE_MAX байт на серию; отпечатки — в базу; края
N−2…N+2 группы — заново (core/functions/skip_edges.py); у каких серий край зрителю поменялся — кадр «skips» вкладкам
этих серий, снят край админа (другая длина файла) — панели кадр admin_changed {tab: "skip", id}. Исход — в очередь и в
паузы источников: отказ (403, 429) или STREAK неудач подряд — источник стоит до следующего окна, нет закрытой части
Kodik — до перезапуска; серии нет у источника, файл испорчен или больше предела — серия брошена до уборки; нагрузка или
видео зрителей — серия вернётся без попытки. Скачанное идёт в трафик окна при любом исходе.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime

from core.classes.clock import utc_now
from core.functions import realtime, skip_edges, skip_queue, skip_store, skip_traffic
from core.functions.skip_queue import Item
from core.modules.skip import audio, cvh_audio, kodik_audio, net, titles

log = logging.getLogger("asoplay.skip")

EPISODE_MAX = 128 * 10 ** 6  # байт закачки на серию
STREAK = 3                   # неудач источника подряд — пауза до следующего окна

status = skip_traffic.status
_streak: dict[str, int] = {}


def is_open(kind: str, now: datetime) -> bool:
    """Источник (вид плеера) не на паузе."""
    until = status["stopped"].get(kind)
    return until is None or until <= now


def _stop(kind: str, until: datetime, why: str, level: int = logging.WARNING) -> None:
    """Пауза источника до until (datetime.max — до перезапуска)."""
    status["stopped"][kind] = until
    _streak[kind] = 0
    when = "restart" if until == datetime.max else until.isoformat(timespec="minutes") + "Z"
    log.log(level, "skip: %s stopped until %s (%s)", kind, when, why)


async def run(item: Item, videos: list, firsts: dict[tuple[str, str], int]) -> bool:
    """Серия item по списку видео тайтла; ответ — идти ли дальше по тайтлу (нет — пауза или нет ffmpeg)."""
    kind, now = item.group.kind, utc_now()
    url = titles.record(videos, item.group, item.episode)
    if url is None:
        await _give_up(item, now, "not in the source list")
        return True
    budget = net.Budget(EPISODE_MAX, net.busy)
    try:
        await _one(item, url, firsts, budget)
    except net.Busy:
        status["state"] = "paused"
        return False
    except audio.NoFfmpeg:
        status["state"] = "no_ffmpeg"
        return False
    except net.Refused as exc:
        _stop(kind, skip_traffic.window_end(now), str(exc))
    except net.Unavailable:
        _stop(kind, datetime.max, "no closed part", logging.INFO)
    except (net.Missing, ValueError) as exc:
        await _give_up(item, now, str(exc) if isinstance(exc, net.Missing) else type(exc).__name__)
    except audio.Bad as exc:
        await _failed(item, now, str(exc))
    except net.FAILURES as exc:
        await _failed(item, now, str(exc) if isinstance(exc, net.Failed) else type(exc).__name__)
        _streak[kind] = _streak.get(kind, 0) + 1
        if _streak[kind] >= STREAK:
            _stop(kind, skip_traffic.window_end(now), f"{STREAK} failures in a row")
    except Exception as exc:  # noqa: BLE001 — сбой одной серии не роняет очередь: три таких — серия брошена
        log.warning("skip: anime %s episode %s broke: %s", item.group.mal_id, item.episode, type(exc).__name__)
        await _failed(item, now, type(exc).__name__)
    else:
        _streak[kind] = 0
        status["done"] += 1
        await asyncio.to_thread(skip_queue.done, item)
    finally:
        await asyncio.to_thread(skip_traffic.spend, utc_now(), budget.used)
    return True


async def _one(item: Item, url: str, firsts: dict[tuple[str, str], int], budget: net.Budget) -> None:
    """Звук окон серии → отпечатки в базу → края группы около серии → кадр «skips» сериям с новым краем, панели —
    кадр admin_changed {tab: "skip", id}, если пересчёт снял край админа: изменение без неё."""
    get = cvh_audio.prints if item.group.kind == "cvh" else kodik_audio.prints
    with audio.episode_dir() as folder:
        prints = await get(url, budget, folder)
    now = utc_now()
    await asyncio.to_thread(skip_store.save_prints, item.group, item.episode, prints, now)
    saved = await asyncio.to_thread(skip_edges.recompute, item.group, item.episode, firsts, now)
    for n in saved.changed:
        await realtime.hub.skips_event(item.group.mal_id, n, item.group.kind, item.group.dub)
    if saved.dropped:
        realtime.hub.social.send({"type": "admin_changed", "tab": "skip", "id": item.group.mal_id})


async def _failed(item: Item, now: datetime, why: str) -> None:
    """Попытка серии не удалась: следующая — позже, после TRIES — серия брошена."""
    status["failed"] += 1
    log.info("skip: anime %s episode %s failed: %s", item.group.mal_id, item.episode, why)
    await asyncio.to_thread(skip_queue.fail, item, now)


async def _give_up(item: Item, now: datetime, why: str) -> None:
    """Серию не взять — брошена до уборки."""
    status["dropped"] += 1
    log.info("skip: anime %s episode %s dropped: %s", item.group.mal_id, item.episode, why)
    await asyncio.to_thread(skip_queue.fail, item, now, True)
