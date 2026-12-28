"""
Самопроверка (П18): окно зрителей — попытки загрузить документ кадра вида плеера и вызовы источников за 15 минут,
в памяти.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запись — время, исход и отпечаток адреса апстрима: 8 знаков sha256 от хоста и пути, без запроса. По отпечаткам
считаются разные адреса неудач; данных зрителя нет. Попытка — только успех или неудача: 4xx апстрима, 204 CVH,
not_found, Refused и уход зрителя сюда не пишутся вовсе (П18 §3 и §13). Ключи — player:<вид> и source:<источник>.
Пишут обработчики запросов, читают автомат и обзор панели из потока — поэтому под threading.Lock.
"""
from __future__ import annotations

import hashlib
import threading
import time
from collections import deque
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

from core.classes import http_public
from core.functions import player_hosts, source_health

SPAN = 15 * 60
CAP = 5000  # записей на ключ: окно — 15 минут, потолок — от наплыва


@dataclass(frozen=True)
class Stats:
    """Счёт окна: попытки, неудачи, разные адреса неудач и с какого времени окно (Unix-секунды)."""

    attempts: int = 0
    failures: int = 0
    addresses_failed: int = 0
    window_from: int = 0


class Window:
    """Попытки по ключам за SPAN секунд."""

    def __init__(self) -> None:
        """Пустое окно."""
        self._lock = threading.Lock()
        self._items: dict[str, deque[tuple[float, bool, str]]] = {}

    def record(self, key: str, ok: bool, address: str, now: float | None = None) -> None:
        """Попытка: успех или неудача; адрес апстрима хранится только отпечатком."""
        at = time.time() if now is None else now
        with self._lock:
            items = self._items.setdefault(key, deque(maxlen=CAP))
            items.append((at, ok, fingerprint(address)))
            while items and items[0][0] < at - SPAN:
                items.popleft()

    def stats(self, key: str, now: float, since: float | None = None) -> Stats:
        """Счёт за 15 минут до now; since — не раньше него (пробное включение считается с его начала)."""
        start = now - SPAN if since is None else max(now - SPAN, since)
        with self._lock:
            items = [item for item in self._items.get(key, ()) if start <= item[0] <= now]
        failed = [item[2] for item in items if not item[1]]
        return Stats(len(items), len(failed), len(set(failed)), int(start))


def fingerprint(address: str) -> str:
    """8 знаков sha256 от хоста и пути адреса, без запроса и фрагмента; не адрес (ключ CVH или VK) и адрес, который
    urlsplit не разбирает («cvh://[x»: anime_id — от зрителя), — от самой строки. Окно не ломает запрос зрителя ни на
    каком адресе: строка с одиночным суррогатом тоже даёт отпечаток (replace)."""
    try:
        parts = urlsplit(address or "")
        raw = f"{parts.hostname.lower()}{parts.path}" if parts.scheme and parts.hostname else (address or "")
    except ValueError:
        raw = address or ""
    return hashlib.sha256(raw.encode("utf-8", "replace")).hexdigest()[:8]


WINDOW = Window()


def attempt(key: str, ok: bool | None, address: str) -> None:
    """Попытка в общее окно процесса — его читает автомат; None — не в счёт, ничего не пишется."""
    if ok is not None:
        WINDOW.record(key, ok, address)


def by_status(status: int) -> bool | None:
    """Исход по коду ответа апстрима: до 400 — успех, 5xx — неудача, 4xx (снятая серия) — не в счёт."""
    return None if 400 <= status < 500 else status < 400


def by_error(exc: BaseException) -> bool | None:
    """Исход по ошибке запроса к плееру: Refused (хост не из списка) и ответ 4xx (raise_for_status) — не в счёт,
    остальное — неудача."""
    if isinstance(exc, http_public.Refused):
        return None
    if isinstance(exc, httpx.HTTPStatusError):
        return None if 400 <= exc.response.status_code < 500 else False
    return False


def document(url: str, ok: bool | None) -> None:
    """Загрузка документа кадра: вид — по адресу (player_hosts.player_kind); адрес не вида (Aksor) — мимо."""
    if (kind := player_hosts.player_kind(url)) is not None:
        attempt(f"player:{kind}", ok, url)


def source_attempt(name: str, op: str, title: str | None, error: object = None) -> None:
    """Вызов источника, те же, что кормят source_health: error None — успех; отказ источника (source_health.kind —
    refusal) — не в счёт; остальное — неудача. Адрес — шаг и тайтл."""
    ok = True if error is None else None if source_health.kind(error) == "refusal" else False
    attempt(f"source:{name}", ok, f"{op}:{title or ''}")
