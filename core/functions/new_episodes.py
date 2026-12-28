"""
Уведомления «Вышла N-я серия «…»» (АП-Л2): круг раз в PERIOD по тайтлам, которые у кого-то в «Смотрю».

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

На каждый тайтл — карточка Shikimori и, когда пора (new_episodes_store.plan), список серий у источника
(new_episodes_source.py). Номер вырос — серия найдена: страницам тайтла кадр «episodes»
(core/functions/realtime_comments.py), людям — уведомление соцсети (new_episodes_send.py); несколько серий сразу —
одна новость. Анонсы не трогаем, первый взгляд запоминает номер без рассылки: старые серии не объявляются.
Незаконченная рассылка повторяется в следующем круге. Карточка говорит, что тайтл вышел, а запись страницы тайтла (по
ней считают досмотр) — нет или ждёт другое число серий: запись перечитывается из каталога (refresh_page), не больше
REREADS за круг. Между тайтлами, где был запрос в сеть или перечитывание, — GAP. Круг — под
GET_LOCK('asoplay:new_episodes', 0) на своём соединении: замок у другого процесса (замена без простоя) — круга нет.
Круги идут, только когда вход через соцсеть включён (as_sessions.enabled): без него уведомлять некого. Первый —
через 1–2 минуты после старта; запуск и остановка — core/lifecycle.py.
"""
from __future__ import annotations

import asyncio
import logging
import random
import time
from typing import Any, Awaitable, Callable

from core.classes import as_sessions
from core.classes.clock import utc_now
from core.functions import new_episodes_send as send, new_episodes_source as source, new_episodes_store as store
from core.functions import realtime
from core.functions.new_episodes_store import Row

log = logging.getLogger("asoplay.new_episodes")

PERIOD = 15 * 60
FIRST = (60, 120)
GAP = 2.0
# Перечитываний страниц тайтлов за круг: у каталога MAL запрос в секунду на процесс (http.MAL_LIMIT) — 4 с из 900, а
# GAP после каждого ставит их в очередь MAL по одному: зритель ждёт за перечитыванием не больше секунды
REREADS = 4

Sleep = Callable[[float], Awaitable[Any]]
_task: asyncio.Task | None = None
# Перечитать страницу тайтла из каталога (title_cache.refresh_later; True — загрузка назначена); подключает
# core/lifecycle.py: functions не импортируют modules
refresh_page: Callable[[int], bool] | None = None


async def startup() -> None:
    """Запустить круги; вход через соцсеть выключен — кругов нет, строка в журнал."""
    global _task
    if not as_sessions.enabled():
        log.info("new episodes: no notices, sign-in with AnimeSocial is off")
        return
    if _task is None:
        _task = asyncio.create_task(_loop())


async def shutdown() -> None:
    """Остановить круги и дождаться отмены задачи (остановка и уход процесса)."""
    global _task
    if _task is not None:
        task, _task = _task, None
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def _loop(sleep: Sleep | None = None) -> None:
    """Круги раз в PERIOD от начала круга; сбой круга — в журнал, следующий — по расписанию."""
    sleep = sleep or asyncio.sleep
    await sleep(random.uniform(*FIRST))
    while True:
        started = time.monotonic()
        try:
            await locked_round(sleep)
        except Exception:  # noqa: BLE001
            log.exception("new episodes: the round failed")
        await sleep(max(0.0, PERIOD - (time.monotonic() - started)))


async def locked_round(sleep: Sleep | None = None) -> None:
    """Круг под замком базы; замок у другого процесса или базы нет — круга нет."""
    try:
        taken = await asyncio.to_thread(store.take_lock)
    except Exception as exc:  # noqa: BLE001 — базы нет: круг — по расписанию
        log.warning("new episodes: no round, the base is not reachable (%s)", type(exc).__name__)
        return
    if taken is None:
        return
    try:
        await run_round(sleep)
    finally:
        await asyncio.to_thread(taken.close)


async def run_round(sleep: Sleep | None = None) -> None:
    """Тайтлы «Смотрю» по порядку номеров; сбой одного тайтла не держит остальные. Запись страницы тайтла отстала от
    карточки — перечитать, пока за круг назначено меньше REREADS: остальные — в следующем, время их записи не
    сдвинулось."""
    sleep = sleep or asyncio.sleep
    watched = await asyncio.to_thread(store.watched)
    rows = await asyncio.to_thread(store.rows)
    pages = await asyncio.to_thread(store.pages)
    left = REREADS
    for mal_id in watched:
        try:
            went, card = await _title(mal_id, rows.get(mal_id), sleep)
            if left and card is not None and store.behind(pages.get(mal_id), card, utc_now()) and _reread(mal_id):
                left, went = left - 1, True
        except Exception as exc:  # noqa: BLE001
            log.warning("new episodes: anime %s: %s", mal_id, type(exc).__name__)
            went = True
        if went:
            await sleep(GAP)


async def _title(mal_id: int, row: Row | None, sleep: Sleep) -> tuple[bool, source.Card | None]:
    """Тайтл круга: незаконченная рассылка — повтор; иначе карточка и, если пора, опрос источника. (был ли запрос в
    сеть, карточка; None — её не брали или её нет)."""
    card = None
    if row is None or row.pending is None:
        card, went = await source.card(mal_id)
        if card is None or (row is None and card.status != "ongoing"):
            return went, card
        row = row or Row(mal_id)
        due = row.due_at
        if not store.plan(row, card, utc_now()):
            if row.due_at != due:
                await asyncio.to_thread(store.save, row)
            return went, card
        await _poll(row, card)
    if row.pending is not None:
        await _send(row, sleep)
    return True, card


def _reread(mal_id: int) -> bool:
    """Перечитать страницу тайтла из каталога; True — загрузка назначена (не назначена — лимит title_cache или
    перечитывание не подключено)."""
    if refresh_page is None or not refresh_page(mal_id):
        return False
    log.info("new episodes: anime %s: the title page is behind the Shikimori card, reread", mal_id)
    return True


async def _poll(row: Row, card: source.Card) -> None:
    """Опрос источника: номер вырос — серия найдена (pending) и кадр страницам, первый взгляд — номер без рассылки;
    источник не ответил — спросим через шаг. Строка записывается в любом случае."""
    now = utc_now()
    try:
        found = await source.latest(row.mal_id, card.names)
    except Exception as exc:  # noqa: BLE001 — спросим через шаг
        log.info("new episodes: anime %s: no episode list (%s)", row.mal_id, type(exc).__name__)
        found = None
    row.checked_at = now
    if found is not None:
        row.videos = min(found.videos, 65535)
        if found.episode > row.episode and row.episode:
            log.info("new episodes: anime %s: episode %s after %s", row.mal_id, found.episode, row.episode)
            row.pending, row.found_at, row.due_at = found.episode, now, None
        elif found.episode > row.episode:
            row.episode = found.episode
    await asyncio.to_thread(store.save, row)
    if row.pending is not None:
        await realtime.hub.episodes_event(row.mal_id, row.pending)


async def _send(row: Row, sleep: Sleep) -> None:
    """Рассылка о сериях после row.episode по row.pending: разослана или брошена — номер принят; иначе — повтор в
    следующем круге."""
    done = await send.deliver(row.mal_id, row.episode + 1, row.pending, row.found_at or utc_now(), sleep)
    if done is None:
        return
    row.episode, row.pending, row.found_at = row.pending, None, None
    if done:
        row.sent_at = utc_now()
    await asyncio.to_thread(store.save, row)
