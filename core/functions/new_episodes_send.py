"""
Уведомления о новых сериях (core/functions/new_episodes.py), часть: рассылка «Вышла 6-я серия «Фрирен»».

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Получатели — у кого тайтл в «Смотрю», кроме тех, у кого уже есть прогресс последней из вышедших серий: начал —
значит, знает. Несколько серий сразу — одно уведомление «Вышли серии 6–8 «Фрирен»». Текст — не длиннее TEXT_MAX
знаков, название — как на странице тайтла (русское, английское, японское; страницы нет — как в списке), адрес —
обычная страница тайтла: прогресс сам приведёт на новую серию. Метод — POST /clients/notify соцсети (clients.md
§13), пачками до BATCH человек, между пачками GAP. Связь с соцсетью у себя не проверяем: кто ни разу не входил
через неё, соцсеть сама считает в ignored; тот же текст тому же человеку за сутки второй раз не уходит
(duplicates), так что повтор пачки после сбоя безопасен. Отказы:
  - 429 — пауза по Retry-After (нет его — минута), до RATE_TRIES раз на пачку;
  - 401 и 403 — рассылки снова через час (ключи клиента чинят в панели соцсети без перезапуска AsoPlay), ERROR —
    не чаще раза в час;
  - 400 и 422 — ERROR, и рассылка брошена: это ошибка AsoPlay, круг не должен на ней крутиться;
  - нет связи и остальное — повтор в следующем круге; через DROP_AFTER после находки рассылку бросают.
"""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timedelta
from typing import Any, Awaitable, Callable

from core.classes import as_api
from core.classes.clock import utc_now
from core.classes.db import connect
from core.config import config

log = logging.getLogger("asoplay.new_episodes")

TEXT_MAX = 200
BATCH = 1000
GAP = 1.0  # соцсеть принимает не больше 60 запросов в минуту
RATE_TRIES = 3
DROP_AFTER = timedelta(hours=6)
AUTH_PAUSE = 3600.0
COUNTS = ("sent", "disabled", "limited", "duplicates", "ignored")

_auth = {"until": float("-inf"), "told": float("-inf")}  # 401/403: рассылки — после until, ERROR — раз в AUTH_PAUSE


def recipients(mal_id: int, episode: int) -> list[int]:
    """Кто смотрит тайтл («Смотрю»), кроме тех, у кого есть прогресс серии episode."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT l.user_id FROM aviev_user_lists l WHERE l.mal_id = %s AND l.status = 'watching'"
                    " AND NOT EXISTS (SELECT 1 FROM aviev_episode_progress p WHERE p.user_id = l.user_id"
                    " AND p.mal_id = l.mal_id AND p.episode_num = %s) ORDER BY l.user_id", (mal_id, episode))
        return [int(row[0]) for row in cur.fetchall()]


def page(mal_id: int) -> tuple[str, str]:
    """Название тайтла, как на его странице (нет страницы в кеше — как в списках), и адрес страницы."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT slug, title_ru, title_en, title_jp FROM aviev_title_pages WHERE mal_id = %s", (mal_id,))
        found = cur.fetchone() or ("",)
        names = [str(name).strip() for name in found[1:] if name and str(name).strip()]
        if not names:
            cur.execute("SELECT title FROM aviev_user_lists WHERE mal_id = %s AND title <> '' LIMIT 1", (mal_id,))
            names = [str(row[0]).strip() for row in cur.fetchall()]
    slug = str(found[0] or "")
    return (names[0] if names else ""), f"{config.SITE_URL}/anime/{mal_id}{'-' + slug if slug else ''}/"


def text(name: str, first: int, last: int) -> str:
    """«Вышла 6-я серия «…»» или «Вышли серии 6–8 «…»»; длинное название укорачивается с «…» до TEXT_MAX знаков
    всего текста, названия нет — без него."""
    head = f"Вышла {last}-я серия" if first >= last else f"Вышли серии {first}–{last}"
    room = TEXT_MAX - len(head) - 3
    if not name:
        return head
    if len(name) > room:
        name = name[:room - 1].rstrip() + "…"
    return f"{head} «{name}»"


async def deliver(mal_id: int, first: int, last: int, found_at: datetime,
                  sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep) -> bool | None:
    """Разослать новость о сериях first–last тайтла mal_id (паузы — sleep круга): True — разослана, False — брошена
    (устарела или отказ 400/422), None — повторить в следующем круге."""
    if utc_now() - found_at > DROP_AFTER:
        log.warning("new episode notice dropped: anime %s episode %s, not sent in %s", mal_id, last, DROP_AFTER)
        return False
    if time.monotonic() < _auth["until"]:
        return None
    users = await asyncio.to_thread(recipients, mal_id, last)
    name, url = await asyncio.to_thread(page, mal_id)
    body = {"text": text(name, first, last), "url": url}
    totals = dict.fromkeys(COUNTS, 0)
    for start in range(0, len(users), BATCH):
        if start:
            await sleep(GAP)
        got = await _post({"users": users[start:start + BATCH], **body}, mal_id, last, sleep)
        if not isinstance(got, dict):
            return got
        for key in COUNTS:
            totals[key] += _count(got.get(key))
    log.info("new episode: anime %s ep %s: %s", mal_id, last, ", ".join(f"{k} {v}" for k, v in totals.items()))
    return True


async def _post(body: dict[str, Any], mal_id: int, last: int,
                sleep: Callable[[float], Awaitable[Any]]) -> dict[str, Any] | bool | None:
    """Одна пачка: ответ соцсети или исход рассылки — False (брошена), None (повторить в следующем круге)."""
    for _ in range(RATE_TRIES):
        try:
            got = await asyncio.to_thread(as_api.call, "POST", "/clients/notify", body=body)
            return got if isinstance(got, dict) else {}
        except as_api.ASApiError as exc:
            if exc.status == 429:
                await sleep(exc.retry_after or 60)
                continue
            if exc.status in (401, 403):
                now = time.monotonic()
                _auth["until"] = now + AUTH_PAUSE
                if now - _auth["told"] >= AUTH_PAUSE:
                    _auth["told"] = now
                    log.error("new episode notices refused: %s %s, again in an hour", exc.status, exc.code)
                return None
            if exc.status in (400, 422):
                log.error("new episode notice rejected: anime %s ep %s: %s %s", mal_id, last, exc.status, exc.code)
                return False
            log.warning("new episode notice: anime %s ep %s: %s %s, again next round", mal_id, last, exc.status,
                        exc.code)
            return None
    return None


def _count(value: Any) -> int:
    """Счётчик из ответа соцсети; не целое — 0."""
    return value if isinstance(value, int) and not isinstance(value, bool) else 0
