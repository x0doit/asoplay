"""
Загрузка списков фильтров для блокировщика рекламы (core/classes/adblock/engine.py): кеш на диске, обновление
по сроку кеша и сборка правил.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Списки AdGuard скачиваются с их адресов и кешируются в core/config/cache/adblock (вне git). Обновление идёт без
перезапуска сервера, к ближайшему истечению кеша настроенных списков; список, который не скачался, берётся из старого
кеша и скачивается снова через LIST_RETRY. Разбор — в потоке (core/classes/adblock/rules.py), те же тексты заново
не разбираются. Кеш на диске читается и пишется тоже в потоке.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import time
from urllib.parse import urlparse

import httpx

from core.classes import disk_cache
from core.classes.adblock import rules
from core.config import config

log = logging.getLogger("asoplay.adblock")

LIST_RETRY = 900.0  # повтор не скачавшегося списка через 15 минут; кеш, которому до истечения меньше, — уже истёкший


class FilterLists:
    """Загрузка списков — основа AdblockEngine. Поля задаёт блокировщик: enabled, filter_urls, cache_ttl, rules,
    _first_pass, _refreshing и _built_from."""

    async def _refresh_forever(self) -> None:
        """Обновлять списки при старте и затем по сроку кеша (_next_wait): без этого правила старели до перезапуска
        сервера. Первый проход, удачный или нет, отпускает wait_ready."""
        while True:
            self._refreshing = True
            try:
                await self._refresh()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("adblock refresh crashed")
            finally:
                self._refreshing = False
                if self._first_pass is not None:
                    self._first_pass.set()
            await asyncio.sleep(await asyncio.to_thread(self._next_wait))

    def _next_wait(self) -> float:
        """Секунд до следующего обновления: до ближайшего истечения кеша настроенных списков (кеш, которому при старте
        23 часа, обновится через час, а не через сутки), но не меньше LIST_RETRY — так повторяется список, который
        не скачался, — и не больше cache_ttl."""
        now = time.time()
        left = []
        for url in self.filter_urls:
            try:
                left.append(_cache_file(url).stat().st_mtime + self.cache_ttl - now)
            except OSError:
                left.append(0.0)
        return min(max(min(left, default=self.cache_ttl), LIST_RETRY), self.cache_ttl)

    async def _refresh(self) -> None:
        """Взять списки (из кеша, пока он свежий, или из сети) и собрать правила заново. Список, который не скачался,
        берётся из устаревшего кеша и не мешает остальным."""
        if not self.enabled:
            return
        texts: list[str] = []
        async with httpx.AsyncClient(timeout=30, follow_redirects=True) as client:
            for url in self.filter_urls:
                try:
                    text = await self._get_filter_text(client, url)
                except Exception as exc:
                    log.warning("adblock list %s failed: %s", _redact_url(url), exc)
                    text = await asyncio.to_thread(self._read_cache, url)
                if text:
                    texts.append(text)
        await self._build(texts)

    async def _get_filter_text(self, client: httpx.AsyncClient, url: str) -> str | None:
        """Текст списка: из кеша на диске, пока до его истечения (cache_ttl) больше LIST_RETRY, иначе из сети
        с записью в кеш. Запас LIST_RETRY берёт списки, скачанные с разницей в секунды, в одно обновление, а не в два
        через 15 минут."""
        cached = await asyncio.to_thread(self._fresh_cache, url)
        if cached is not None:
            return cached
        response = await client.get(url)
        response.raise_for_status()
        text = response.text
        # tmp и os.replace: два процесса — один файл
        await asyncio.to_thread(disk_cache.replace_file, _cache_file(url), text.encode("utf-8"))
        return text

    def _fresh_cache(self, url: str) -> str | None:
        """Текст списка из кеша на диске, пока до его истечения больше LIST_RETRY, иначе None (в потоке)."""
        config.ADBLOCK_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        cache_file = _cache_file(url)
        if cache_file.exists() and time.time() - cache_file.stat().st_mtime < self.cache_ttl - LIST_RETRY:
            return cache_file.read_text(encoding="utf-8", errors="ignore")
        return None

    def _read_cache(self, url: str) -> str | None:
        """Список из кеша на диске в любом возрасте или None."""
        try:
            return _cache_file(url).read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return None

    async def _load_cached(self) -> None:
        """Правила из кеша настроенных списков — при старте, до загрузки из сети. Списки, убранные из настроек,
        не подхватываются, даже если их файлы ещё лежат в кеше."""
        texts = await asyncio.to_thread(lambda: [t for t in (self._read_cache(url) for url in self.filter_urls) if t])
        await self._build(texts)

    async def _build(self, texts: list[str]) -> None:
        """Собрать правила из текстов списков — в потоке, чтобы ~2 с разбора не держали сервер. Те же тексты, из
        которых собраны действующие правила, заново не разбираются: повтор не скачавшегося списка раз в 15 минут
        ничего не стоит."""
        built_from = tuple(hash(text) for text in texts)
        if not texts or built_from == self._built_from:
            return
        self.rules = await asyncio.to_thread(rules.compile_rules, texts)
        self._built_from = built_from
        log.info(
            "adblock ready: filters=%s rules=%s hosts=%s regex=%s",
            self.rules.loaded_filters,
            self.rules.parsed_rules,
            len(self.rules.block_hosts),
            len(self.rules.block_regexes),
        )


def _cache_file(url: str):
    """Файл кеша для адреса списка."""
    return config.ADBLOCK_CACHE_DIR / f"{hashlib.sha256(url.encode('utf-8')).hexdigest()[:16]}.txt"


def _redact_url(url: str) -> str:
    """Адрес для журнала: без строки запроса, путь обрезан."""
    try:
        parsed = urlparse(url)
        return f"{parsed.scheme}://{parsed.netloc}{parsed.path[:80]}"
    except Exception:
        return url[:120]
