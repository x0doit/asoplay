"""
Прокси плеера, часть: закрытая часть Kodik (core/closed, вне git) для открытого кода — длина серии у озвучки и
ссылки по качествам.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Закрытая часть лежит в core/closed/ (папка — в .gitignore, на сервер её кладут отдельно, выкладка её не трогает).
Открытый код зовёт её, только если она есть: импорт — при первом вызове, один раз на процесс. Файла нет — None молча;
любая другая ошибка импорта, в том числе нет зависимости внутри части, — одна строка WARNING с именем класса ошибки, без
текста: сломанная часть не выглядит отсутствующей. Чужая разметка (kodik_foreign.py) берёт у неё только длину серии;
нет части (ready) или длины — «unknown», чужой кнопки нет. Свой плеер (kodik_own.py) берёт ссылки по качествам и их
срок (stream); нет части или годных ссылок — кадр Kodik, как раньше. Круг самопроверки пишет её состояние строкой
журнала по документу Kodik своей пробы — только при смене, первая после старта процесса — всегда (probes.py,
round_line); в открытый /health его нет.
"""
from __future__ import annotations

import asyncio
import importlib
import logging
import math
from collections.abc import Mapping
from typing import Any

from core.functions import player_hosts

log = logging.getLogger("asoplay.player_proxy")

MODULE = "core.closed.kodik_stream"
WAIT = 25.0  # срок одного вызова, с: у самой части свой — 20 с


class _Part:
    """Закрытая часть: state — "" (ещё не загружали), absent, broken или ok; call — её функция при ok; seen —
    документ Kodik круга самопроверки (адрес, html) или None; said — состояние в последней строке круга ("" — строки
    ещё не было)."""

    def __init__(self) -> None:
        """Ещё не загружали."""
        self.state = ""
        self.call: Any = None
        self.seen: tuple[str, str] | None = None
        self.said = ""


_part = _Part()


def _load() -> Any:
    """Функция закрытой части или None; импорт — один раз на процесс."""
    part = _part
    if not part.state:
        part.state = "broken"
        try:
            part.call = importlib.import_module(MODULE).kodik_stream
            part.state = "ok"
        except ModuleNotFoundError as exc:
            if exc.name in {"core.closed", MODULE}:
                part.state = "absent"
            else:
                log.warning("kodik closed part not loaded: %s", type(exc).__name__)
        except Exception as exc:  # noqa: BLE001 — сломанная часть не роняет ни запрос, ни круг
            log.warning("kodik closed part not loaded: %s", type(exc).__name__)
    return part.call if part.state == "ok" else None


def ready() -> bool:
    """Есть ли рабочая закрытая часть (импорт — при первом вызове): нет — длины не будет, документы не нужны."""
    return _load() is not None


async def _ask(address: str, html: str | None) -> Any:
    """Ответ части по адресу документа Kodik (html — уже взятый документ); части нет, она не ответила в срок или
    упала — None."""
    call = _load()
    if call is None:
        return None
    try:
        return await asyncio.wait_for(call(address, html), WAIT)
    except Exception as exc:  # noqa: BLE001 — сбой части: ответа нет
        log.warning("kodik closed part failed: %s", type(exc).__name__)
        return None


async def length(address: str, html: str | None = None) -> float | None:
    """Длина серии у озвучки по адресу её документа Kodik (html — уже взятый документ): части нет, она не ответила в
    срок, упала или ответ не годен — None."""
    value = getattr(await _ask(address, html), "duration", None)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        return None
    return float(value)


async def stream(address: str, html: str | None = None) -> dict[str, Any] | None:
    """Ссылки для нашего кадра (kodik_own.py): {qualities: {высота: адрес}, expires_at: Unix-время или None}. Годны
    качества целым числом от 144 до 4320 с адресом https вида kodik (player_hosts.player_kind); таких нет, части нет,
    она не ответила или упала — None."""
    found = await _ask(address, html)
    qualities = getattr(found, "qualities", None)
    if not isinstance(qualities, Mapping):
        return None
    good = {height: url for height, url in qualities.items()
            if isinstance(height, int) and not isinstance(height, bool) and 144 <= height <= 4320
            and isinstance(url, str) and url.startswith("https://") and player_hosts.player_kind(url) == "kodik"}
    if not good:
        return None
    expires = getattr(found, "expires_at", None)
    return {"qualities": good,
            "expires_at": expires if isinstance(expires, int) and not isinstance(expires, bool) else None}


def seen(address: str, html: str) -> str:
    """Документ Kodik, взятый пробой самопроверки (probes.py): последний — для строки круга (round_state); html
    возвращается как есть."""
    _part.seen = (address, html)
    return html


async def round_state() -> str:
    """Состояние части для строки круга самопроверки по документу круга (seen), документ забывается: absent — части
    нет, broken — не загрузилась, ok — длина есть, none — длины нет, unknown — документа у круга нет."""
    doc, _part.seen = _part.seen, None
    if _load() is None:
        return _part.state
    if doc is None:
        return "unknown"
    return "ok" if await length(*doc) else "none"


async def round_line() -> str | None:
    """Состояние для строки круга (round_state) — только при смене, первая после старта процесса — всегда, как строки
    самой самопроверки; то же состояние — None. Часть зовётся в каждом круге: вызов и есть проверка."""
    state = await round_state()
    if state == _part.said:
        return None
    _part.said = state
    return state
