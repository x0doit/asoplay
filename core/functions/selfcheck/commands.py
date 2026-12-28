"""
Самопроверка (П18): команды панели автомату — «Включить снова» после дребезга.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Команда идёт под замком автомата (loop.lock), как конец круга: состояние в памяти одно, строку selfcheck пишет только
автомат (П18 §6, Ж). Строка и запись журнала панели (health.reset) — одной транзакцией: запись делает record(курсор,
было), её даёт админ-API (core/admin/health.py) — сторож импортов не даёт core/functions звать admin. База не
записала — состояние в памяти прежнее, ошибка — вызвавшему. Записала — смена идёт журналу сервера, сайту и панели,
как смена круга (publish.py).
"""
from __future__ import annotations

import asyncio
import copy
import time
from typing import Any, Callable

from core.functions.selfcheck import loop, publish, state
from core.functions.selfcheck.model import Change
from core.functions.selfcheck.rules import NotFlapping, reset as reset_rule

# Запись журнала панели в транзакции строки: (курсор, состояние цели до сброса, как в журнале сервера)
Record = Callable[[Any, str], None]


async def reset(what: str, name: str, record: Record) -> Change:
    """«Включить снова»: только после дребезга (иначе NotFlapping, ничего не пишется) — пробно, автовыключения с нуля.
    Цели нет у автомата (Alloha не пробуется, строку ещё не прочли) — дребезга нет, тоже NotFlapping."""
    async with loop.lock:
        group = loop.groups.get(what)
        target = group.targets.get(name) if group is not None else None
        if target is None:
            raise NotFlapping(name)
        kept, before = copy.deepcopy(target), target.label()
        change = reset_rule(group, name, int(time.time()), loop.mode())
        try:
            text = state.encode(loop.groups)
            await asyncio.to_thread(state.save, text, lambda cur: record(cur, before))
        except Exception:
            group.targets[name] = kept  # ни строки, ни записи журнала: в памяти — как было
            raise
        await publish.changed(loop.groups, [change], saved=True)
        publish.take(loop.groups, loop.last)
    return change
