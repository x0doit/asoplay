"""
Паузы апстримов cached_fetch: после 429 — любого, сколько просит Retry-After (без него — RATE_LIMIT_WAIT); после двух
сбоев соединения — 10 секунд, только у апстримов каталога (AniList, API Shikimori, поиск old.yummyani).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Паузы ставит и снимает core/classes/http_cache.py (_fetch_uncached), сбрасывает — его shutdown; словари общие: их
берут через него (http_cache._rate_limited, _upstream_retry_after, _upstream_connect_failures).
"""
from __future__ import annotations

import email.utils
import time
from datetime import datetime, timezone

RATE_LIMIT_WAIT = 30.0  # 429 без Retry-After — пауза апстрима, секунд
_upstream_retry_after: dict[str, float] = {}  # пауза после сбоев соединения: снимает любой ответ апстрима
_rate_limited: dict[str, float] = {}  # пауза после 429: держится свой срок, ответы, бывшие в пути, её не снимают
_upstream_connect_failures: dict[str, int] = {}


def _paused(host: str, *, connect: bool = True) -> bool:
    """Апстрим на паузе: после 429 — любой; после сбоев соединения — при connect (эту паузу ставят только каталогу)."""
    now = time.monotonic()
    return (connect and _upstream_retry_after.get(host, 0) > now) or _rate_limited.get(host, 0) > now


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
