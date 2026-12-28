"""
Вызов источника видео по маршрутам: напрямую, а если так не вышло, тем же шагом через мост VPN.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

source_call зовёт источник сначала напрямую, а если он так недоступен — тем же шагом через мост VPN (routed); сбой
засчитывается источнику (core/functions/source_health.py), только если не помог ни один маршрут, ошибка разбора — по
тайтлу запроса (sources.request_title). Тот же исход идёт в окно зрителей самопроверки (selfcheck/window.py);
проба самопроверки зовёт routed — мимо обоих. Плееры остаются прямыми: их ссылки на поток привязаны к IP, который их открыл.
Скрейпер и свой клиент источника для маршрута — extractor, on_route и native: через мост — их копии на его клиентах,
новые при смене моста; shutdown() закрывает эти копии при остановке сервера (core/lifecycle.py). Реестр, ключи
найденного и сторож шага — core/functions/sources.py.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

import httpx
from fastapi import HTTPException

from core.classes import http
from core.classes.vpn import bridge as vpn_bridge
from core.functions import source_health, sources
from core.functions.selfcheck import window as selfcheck_window
from core.functions.source_registry import NATIVE_SOURCES, SOURCES

log = logging.getLogger("asoplay")  # тот же журнал, что у sources.py до деления


# ---------- direct-first source routing ----------
# Sources are reached directly. When a source fails that way, the same step is
# repeated through the VPN bridge, and the source keeps using the bridge for a
# while (http.route_order). Players stay direct: their stream links are bound
# to the IP that opened them.
_ROUTE_ERRORS = (httpx.TransportError, OSError, asyncio.TimeoutError, TimeoutError)
_vpn_http: tuple[str, Any, Any] | None = None
_vpn_extractors: dict[str, Any] = {}
_vpn_natives: dict[str, tuple[str, Any]] = {}


def _bridge_proxy() -> str:
    """Адрес моста VPN; моста нет — ConnectError, как у недоступной сети."""
    proxy = vpn_bridge.proxy_url()
    if proxy is None:
        raise httpx.ConnectError("VPN bridge is not available")
    return proxy


def _anicli_http(source: str, route: str) -> tuple[Any, Any]:
    """Клиенты anicli-api для маршрута: прямые — свои у источника, через VPN — общие, новые при смене моста."""
    global _vpn_http
    if route == "direct":
        return SOURCES[source].http, SOURCES[source].http_async
    proxy = _bridge_proxy()
    if _vpn_http is None or _vpn_http[0] != proxy:
        from anicli_api._http import HTTPAsync, HTTPSync
        _vpn_http = (proxy, HTTPSync(proxy=proxy, trust_env=False), HTTPAsync(proxy=proxy, trust_env=False))
    return _vpn_http[1], _vpn_http[2]


def extractor(source: str, route: str):
    """Скрейпер источника для маршрута: прямой — из реестра, через VPN — его копия на клиентах моста."""
    if route == "direct":
        return SOURCES[source]
    sync_client, async_client = _anicli_http(source, route)
    ext = _vpn_extractors.get(source)
    if ext is None or ext.http is not sync_client:
        ext = type(SOURCES[source])(http_client=sync_client, http_async_client=async_client)
        _vpn_extractors[source] = ext
    return ext


def on_route(source: str, obj, route: str):
    """Point a cached anicli result at a route's clients; its children inherit them."""
    if hasattr(obj, "http") and hasattr(obj, "http_async"):
        obj.http, obj.http_async = _anicli_http(source, route)
    return obj


def native(source: str, route: str):
    """Свой клиент источника для маршрута: прямой — из реестра, через VPN — его копия с прокси моста."""
    if route == "direct":
        return NATIVE_SOURCES[source]
    proxy = _bridge_proxy()
    cached = _vpn_natives.get(source)
    if cached is None or cached[0] != proxy:
        cached = (proxy, type(NATIVE_SOURCES[source])(proxy=proxy))
        _vpn_natives[source] = cached
    return cached[1]


class RoutesFailed(Exception):
    """Не помог ни один маршрут: last — последняя ошибка маршрута; None — срок вышел раньше."""

    def __init__(self, last: BaseException | None) -> None:
        """Последняя ошибка маршрута или None."""
        super().__init__(str(last) if last else "timeout")
        self.last = last


async def routed(source: str, op: str, run, timeout: float):
    """Await run(route) directly and, when the source is unreachable that way, through the VPN bridge, all within
    timeout. The route that worked is remembered. Nothing is counted here (source_call does it), so the self-check
    probe goes this way too. Every route failed — RoutesFailed; other errors of the step pass as they are."""
    route_key = f"source:{source}"
    routes = http.route_order(route_key)
    deadline = time.monotonic() + timeout
    last_exc: BaseException | None = None
    for n, route in enumerate(routes):
        remaining = deadline - time.monotonic()
        if remaining <= 0.2:
            break
        # The first route leaves at least half of the budget to the second one.
        budget = remaining / 2 if n + 1 < len(routes) else remaining
        try:
            result = await asyncio.wait_for(run(route), timeout=budget)
        except _ROUTE_ERRORS as exc:
            last_exc = exc
            log.info("%s %s failed via %s: %s", source, op, route, str(exc) or type(exc).__name__)
            continue
        http.remember_route(route_key, route)
        return result
    raise RoutesFailed(last_exc)


async def source_call(source: str, op: str, run, timeout: float):
    """Await run(route) by routes (routed) and count the result for the source (source_health) and in the self-check
    viewers' window. A failure counts against the source only when every route failed, so a direct outage that the
    bridge covers never cools it down. Parse errors count per title (request_title), so one broken title never
    cools it."""
    if not source_health.is_available(source):
        raise sources._source_unavailable(source)
    started = time.perf_counter()
    try:
        result = await routed(source, op, run, timeout)
    except HTTPException:
        raise
    except RoutesFailed as failed:
        error = failed.last or f"{op} timeout after {timeout}s"
        source_health.mark_failure(source, error)
        selfcheck_window.source_attempt(source, op, sources.request_title.get(), error)
        if failed.last is None or isinstance(failed.last, (asyncio.TimeoutError, TimeoutError)):
            raise HTTPException(504, f"{op} timeout") from None
        raise HTTPException(502, f"{op} failed: {failed.last}") from None
    except Exception as exc:
        source_health.mark_failure(source, exc, sources.request_title.get())
        selfcheck_window.source_attempt(source, op, sources.request_title.get(), exc)
        raise
    source_health.mark_success(source, int((time.perf_counter() - started) * 1000))
    selfcheck_window.source_attempt(source, op, sources.request_title.get())
    return result


# ---------- остановка ----------
async def shutdown() -> None:
    """Закрыть клиенты источников, открытые через мост VPN (core.py — при остановке сервера)."""
    for _proxy, client in list(_vpn_natives.values()):
        await client.close()
    if _vpn_http is not None:
        await _vpn_http[2].aclose()
        _vpn_http[1].close()
