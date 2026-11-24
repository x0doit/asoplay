"""
Паузы апстримов каталога (AniList, API Shikimori, поиск old.yummyani): после двух сбоев соединения — 10 секунд, после
429 — сколько просит Retry-After (без него — RATE_LIMIT_WAIT).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Паузы ставит и снимает core/classes/http_cache.py (_fetch_uncached), сбрасывает — его shutdown; словари общие: их
берут через него (http_cache._rate_limited, _upstream_retry_after, _upstream_connect_failures).
"""
from __future__ import annotations

import email.utils
import time
from datetime import datetime, timezone

RATE_LIMIT_WAIT = 30.0  # 429 без Retry-After — пауза апстрима каталога, секунд
_upstream_retry_after: dict[str, float] = {}  # пауза после сбоев соединения: снимает любой ответ апстрима
_rate_limited: dict[str, float] = {}  # пауза после 429: держится свой срок, ответы, бывшие в пути, её не снимают
_upstream_connect_failures: dict[str, int] = {}


def _paused(host: str) -> bool:
    """Апстрим каталога на паузе: после сбоев соединения или после 429."""
    now = time.monotonic()
    return _upstream_retry_after.get(host, 0) > now or _rate_limited.get(host, 0) > now


def _retry_after(value: str | None) -> float:
    """Пауза по Retry-After — секунды или дата HTTP, от 1 секунды до часа; нет или не читается — RATE_LIMIT_WAIT."""
    try:
        wait = float(value)
    except (TypeError, ValueError):
        try:
            wait = (email.utils.parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds()
        except (TypeError, ValueError):
            wait = RATE_LIMIT_WAIT
    return min(3600.0, max(1.0, wait))
