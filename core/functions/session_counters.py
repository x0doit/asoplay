"""
Числа колокольчика из соцсети: кого из сессий человека спрашивать, GET /me/counters токеном одной из них (сеть —
session_me) и что значит отказ. Память, поводы и кадры — core/functions/social_counters.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Сессию на паузе и в окно «соцсеть лежит» не спрашивают. Ответ — три числа, баланса нет. Отказ:
- FINAL — машинные коды email_unconfirmed и account_banned: у этой сессии чисел пока нет, её переспрашивают через
  social_counters.REASK; в журнал — только код;
- Gone — сессия закрывается обычным путём (sessions.touch_session: /me заново скажет, что её нет);
- всё прочее — временно, без паузы сессии (её /me работает дальше; окно as_health для сети и обслуживания — как у /me):
  404 route_not_found, пока соцсеть выкладывается, 403 bad_response от прокси, client_forbidden, 5xx, 429, сбой базы в
  access_token — следующая сессия, потом повтор со своим отступом человека: сбои подряд — не раньше BACKOFF,
  2 × BACKOFF, … до BACKOFF_MAX секунд, а Retry-After отказа (429, 503) — не раньше него; ответ и перерыв — сброс.
"""
from __future__ import annotations

import contextlib
import logging
import time
from typing import Any

from core.classes import as_health
from core.functions import session_me, session_people, sessions

log = logging.getLogger("asoplay.realtime")

FIELDS = ("messages", "notifications", "friend_requests")
FINAL = ("email_unconfirmed", "account_banned")
REASK = 900.0  # отказ из FINAL: эту сессию — снова не раньше чем через 15 минут (почту могли подтвердить)
BACKOFF, BACKOFF_MAX = 30.0, 600.0
Failure = tuple[int, str, "Exception | None"]  # сбой запроса: Retry-After, код, исключение не от соцсети

_refused: dict[int, dict[str, float]] = {}  # человек → сессии с отказом из FINAL → когда переспросить (monotonic)
_failing: dict[int, tuple[int, float]] = {}  # человек → (сбоев подряд, не раньше — monotonic)


def live(hub: Any, user_id: int) -> list[tuple[str, str, str]]:
    """Кого спрашивать: живые вкладки человека — (сессия, адрес, браузер), сессии без повторов и без свежего отказа."""
    now, refused, seen = time.monotonic(), _refused.get(user_id, {}), {}
    for conn_id in list(hub.by_user.get(user_id, ())):
        conn = hub.conns.get(conn_id)
        if conn is not None and conn.session and conn.session not in seen and refused.get(conn.session, 0.0) <= now:
            seen[conn.session] = (conn.ip, conn.ws.headers.get("user-agent") or "")
    return [(session, ip, agent) for session, (ip, agent) in seen.items()]


def refused(user_id: int, new: list[str] | tuple[str, ...] = ()) -> float | None:
    """Запомнить отказ сессий new на REASK; ответ — через сколько секунд выйдет ближайший срок отказа (None — отказов
    нет). Вышедшие сроки выбрасываются: такие сессии снова спрашивают, а ожидание всегда больше нуля."""
    now = time.monotonic()
    found = _refused.setdefault(user_id, {})
    found.update(dict.fromkeys(new, now + REASK))
    for session in [session for session, until in found.items() if until <= now]:
        del found[session]
    if not found:
        _refused.pop(user_id, None)
        return None
    return min(found.values()) - now


def forget(user_id: int) -> None:
    """Перерыв: отказы и отступ человека забыть — новый визит спросит его сессии снова."""
    _refused.pop(user_id, None)
    _failing.pop(user_id, None)


def failed(user_id: int, failures: list[Failure]) -> float:
    """Сбой запроса человека: отступ растёт (BACKOFF, 2 × BACKOFF, … до BACKOFF_MAX), Retry-After — не раньше него (до
    часа); в журнал — только первый сбой серии. Ответ — сколько секунд ждать."""
    count = _failing.get(user_id, (0, 0.0))[0] + 1
    wait = max(min(BACKOFF_MAX, BACKOFF * 2 ** (count - 1)), min(3600.0, float(max(f[0] for f in failures))))
    _failing[user_id] = (count, time.monotonic() + wait)
    if count == 1:
        retry_after, reason, exc = failures[-1]
        log.warning("Anime Social counters failed for %s (%s): next try in %.0f s", user_id, reason, wait, exc_info=exc)
    return wait


def wait(user_id: int) -> float:
    """Сколько ещё ждать до запроса человека после сбоев подряд; 0 — можно."""
    return max(0.0, _failing.get(user_id, (0, 0.0))[1] - time.monotonic())


def answered(user_id: int) -> None:
    """Соцсеть ответила: отступ человека сброшен."""
    _failing.pop(user_id, None)


def numbers(data: Any) -> dict[str, int] | None:
    """Ответ /me/counters → три числа (баланс и прочее не берём); испорченный ответ — None."""
    if not isinstance(data, dict):
        return None
    return {key: data[key] if type(data.get(key)) is int and data[key] >= 0 else 0 for key in FIELDS}


def fetch(live: list[tuple[str, str, str]]) -> tuple[dict[str, int] | None, list[str], list[Failure]]:
    """В потоке: числа токеном первой живой сессии (сессия, адрес, браузер), которая ответила; None — ни одна. Второе —
    сессии с отказом из FINAL (их переспрашивают не раньше REASK), третье — сбои заданных запросов: (Retry-After, код,
    исключение, если оно не от соцсети). Сессию на паузе и в окно не спрашивают — это не сбой."""
    refused: list[str] = []
    failures: list[Failure] = []
    for session, ip, agent in live:
        if as_health.down() or session_me.paused(session):
            continue
        try:
            found = numbers(session_me.get(session, "/me/counters", ip, agent, final=FINAL, pause=False))
        except session_me.Refused:
            refused.append(session)
            continue
        except session_me.Gone:
            session_people.forget(session)  # /me заново: соцсеть скажет, что сессии нет, — она закроется
            with contextlib.suppress(Exception):
                sessions.touch_session(session, ip, agent)
            continue
        except session_me.Unavailable as exc:
            failures.append((exc.retry_after, exc.reason or "unavailable", None))
            continue
        except Exception as exc:  # noqa: BLE001 — база в access_token и прочее: временно, повтор с отступом
            failures.append((0, type(exc).__name__, exc))
            continue
        if found is not None:
            return found, refused, failures
    return None, refused, failures
