"""
Блокировка рекламы в плеере (Shield) из окружения: включена ли, свои списки фильтров, хосты-исключения, срок
кеша списков, пределы правил. Папка кеша списков — config.ADBLOCK_CACHE_DIR. Имена берут через config
(config.adblock_enabled()).

Автор: Чепела Даниэль Максимович.
"""
from __future__ import annotations

import os


def _csv(name: str) -> tuple[str, ...]:
    """Список через запятую из переменной окружения."""
    raw = os.environ.get(name, "")
    return tuple(x.strip() for x in raw.split(",") if x.strip())


def adblock_enabled() -> bool:
    """AV_ADBLOCK_ENABLED=0 выключает фильтр; без переменной он включён."""
    raw = os.environ.get("AV_ADBLOCK_ENABLED")
    if raw is None:
        return True
    return raw.strip().lower() not in {"0", "false", "no", "off"}


def adblock_filter_urls() -> tuple[str, ...]:
    """AV_ADBLOCK_FILTER_URLS — свои списки фильтров вместо встроенных."""
    return _csv("AV_ADBLOCK_FILTER_URLS")


def adblock_allow_hosts() -> tuple[str, ...]:
    """AV_ADBLOCK_ALLOW_HOSTS — хосты, которые фильтр не трогает."""
    return _csv("AV_ADBLOCK_ALLOW_HOSTS")


def adblock_cache_ttl() -> int:
    """AV_ADBLOCK_CACHE_TTL — сколько секунд списки фильтров живут в кеше (не меньше часа)."""
    return max(3600, int(os.environ.get("AV_ADBLOCK_CACHE_TTL", "86400")))


def adblock_regex_limit() -> int:
    """AV_ADBLOCK_REGEX_LIMIT — сколько правил-регулярок держать."""
    return int(os.environ.get("AV_ADBLOCK_REGEX_LIMIT", "25000"))


def adblock_snippet_limit() -> int:
    """AV_ADBLOCK_SNIPPET_LIMIT — сколько правил-фрагментов держать."""
    return int(os.environ.get("AV_ADBLOCK_SNIPPET_LIMIT", "25000"))
