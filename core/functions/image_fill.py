"""
Наполнение хранилища картинок заранее: тайтл целиком — постер, баннер AniList и персонажи (адреса —
core/functions/image_titles.py) — лежит на диске до первого зрителя.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Тайтлы ставит расписание (core/functions/image_schedule.py) в очередь (core/functions/image_queue.py). Отметка
«наполнен» (image_titles.mark) — только когда ответили каталог и AniList («нет» — тоже ответ) и каждая картинка тайтла
скачана, уже лежала или окончательно не отдаётся (4xx, не растровая, адрес не наш); иначе тайтл ждёт (Wait)
и повторяется. Картинки идут тем же путём, что /proxy/img (image_proxy.fetch): те же проверки адреса и одна закачка
на адрес.

Темп и паузы источников — core/functions/image_pace.py: источник на паузе или сбой — тайтл ждёт (Wait) и повторяется
в своё время. Работник не умирает от сбоя одной работы; смена состояния — кадр панели (image_upkeep.announce).
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from core.classes import image_proxy, image_store
from core.functions import image_hosts, image_pace, image_queue, image_titles, image_upkeep, site_settings
from core.functions.image_queue import Job
from core.functions.image_pace import (ANILIST, CATALOG, GAP, JIKAN_GAP, RETRY, TRIES, Wait, ask, ok, pace, ready,
                                       refused, trouble)

log = logging.getLogger("asoplay.images")

_VISITOR = "image-fill"


_worker_task: asyncio.Task | None = None
_state = [""]                   # последнее состояние, о котором сказали панели
counters = {"done": 0, "failed": 0}


async def _picture(url: str, mal_id: int, kind: str, hosts: tuple[str, ...], skip: set[str]) -> None:
    """Картинка тайтла — в хранилище; уже лежала — её тайтл и вид в строку; окончательный отказ — адрес в skip."""
    if image_hosts.url_refusal(url, hosts):
        return
    found = await asyncio.to_thread(image_store.find, image_store.key_of(image_proxy.canonical(url)))
    if found is not None:
        await asyncio.to_thread(image_store.tag, found.key, mal_id, kind)
        return
    host = image_hosts.url_host(url)
    ready(host)
    await pace(host, GAP)
    entry = image_hosts.entry_for(host, hosts) or ""
    try:
        stored = await image_proxy.fetch(url, allowed=lambda target: image_hosts.url_refusal(target, hosts) is None,
                                         key=entry, via=site_settings.proxy_via(entry), visitor=_VISITOR, mal_id=mal_id,
                                         kind=kind)
    except image_proxy.Busy:
        raise Wait(time.time() + 5) from None
    except image_proxy.Refused:
        return
    except image_proxy.Failed as exc:
        if exc.upstream == 403:
            skip.add(url)  # этот адрес — окончательно; с трёх разных подряд — пауза хоста и попытка тайтла
            wait = refused(host, url)
            if wait is not None:
                raise wait from None
            return
        if exc.upstream is not None and exc.upstream < 500 and exc.upstream != 429:
            skip.add(url)  # нет такой (4xx) или не растровая (200 не картинкой) — окончательно, хост ответил
            ok(host)
            return
        if exc.upstream is None and not exc.network:
            raise Wait(time.time() + RETRY, own=True) from None  # сбой своего диска
        raise trouble(host, exc.upstream == 429) from None
    if stored.path is None:
        raise Wait(time.time() + RETRY, own=True)  # строка не записалась: файла нет, картинка не скачана
    ok(host)


async def _title(job: Job, skip: set[str] | None = None) -> None:
    """Тайтл целиком: баннер, персонажи, все картинки, кроме окончательно отказанных (skip, копится в нём), — потом
    отметка «наполнен». Скрыли, пока ждал, — без него."""
    if site_settings.hidden(job.mal_id):
        return
    hosts, skip = site_settings.img_hosts(), set(job.skip) if skip is None else skip
    banner = job.banner
    if banner is None:
        banner = (await ask(ANILIST, GAP, lambda: image_titles.banners([job.mal_id]))).get(job.mal_id, "")
    people = await ask(CATALOG, JIKAN_GAP, lambda: image_titles.characters(job.mal_id))
    for url, kind in [(job.poster, "poster"), (banner, "banner"), *((url, "character") for url in people)]:
        if url and url not in skip:
            await _picture(url, job.mal_id, kind, hosts, skip)
    await asyncio.to_thread(image_titles.mark, job.mal_id, job.poster)
    counters["done"] += 1


async def _worker() -> None:
    """Тайтлы по одному; сбой одной работы — в журнал, работник живёт дальше."""
    while True:
        try:
            job = await image_queue.take()
            skip = set(job.skip)
            try:
                await _title(job, skip)
                image_queue.done(job.mal_id)
            except Wait as wait:
                _again(job._replace(skip=frozenset(skip)), wait)
            except Exception:  # noqa: BLE001 — без отметки опрос или ночь вернут тайтл
                image_queue.done(job.mal_id)
                counters["failed"] += 1
                log.exception("Image fill failed for title %s", job.mal_id)
            _tell()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 — неожиданное вне работы: не крутиться, а жить
            log.exception("Image fill worker step failed")
            await asyncio.sleep(1)


def _again(job: Job, wait: Wait) -> None:
    """Тайтл ждёт — снова в очередь. Свой сбой — попытка: после TRIES тайтл уходит без отметки до следующей ночи;
    тайтл, из-за которого встала пауза, после неё идёт не первым."""
    tries = job.tries + wait.own
    if tries >= TRIES:
        image_queue.done(job.mal_id)
        counters["failed"] += 1
        log.warning("Image fill gives title %s up until the next night", job.mal_id)
        return
    image_queue.put_back(job._replace(after=wait.until + (RETRY if wait.own else 0), tries=tries))


def state() -> dict[str, Any]:
    """Для панели: off (AV_IMG_FILL не включён) | paused (все тайтлы ждут) | running | idle, тайтлы в очереди,
    сделано и сбои с запуска, конец самой дальней паузы."""
    now = time.time()
    pauses = [until for until in image_pace.paused_until().values() if until > now]
    queued = image_queue.queued()
    current = ("off" if _worker_task is None else "paused" if image_queue.waiting(now)
               else "running" if queued else "idle")
    return {"state": current, "queued": queued, "done": counters["done"], "failed": counters["failed"],
            "paused_until": int(max(pauses)) if pauses else None}


def _tell() -> None:
    """Состояние сменилось — кадр панели сразу; идёт наполнение — не чаще раза в минуту."""
    current = state()["state"]
    image_upkeep.announce(force=current != _state[0])
    _state[0] = current


def start() -> None:
    """Запустить очередь (из image_schedule.startup)."""
    global _worker_task
    if _worker_task is None:
        _worker_task = asyncio.create_task(_worker())


async def stop() -> None:
    """Остановить очередь; она не сохраняется — опрос и ночь наберут её снова."""
    global _worker_task
    task, _worker_task = _worker_task, None
    if task is not None:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
