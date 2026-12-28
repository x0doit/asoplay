"""
Самопроверка (П18): строка aviev_site_settings name = "selfcheck" — что из состояния автомата переживает перезапуск.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

value — JSON: у каждого вида плеера и источника state, reason, trial, since, history (последние 50 смен),
auto_offs (за сутки) и gives_frames; updated_by = NULL — пишет автомат. Перед записью — размер в байтах UTF-8:
больше 48 КБ — громкий отказ в журнал, строка не пишется, тихой обрезки нет (П18 §6, Е). Счёт проб, окно зрителей
и отметки (held, наша сторона, тайтл пробы) — в памяти: после перезапуска их даёт первый круг. Чтение и запись
строки — read и save (запись журнала панели у команды — в той же транзакции), замок круга в базе — take_lock
(GET_LOCK без ожидания, как у lists_sweep); всё это — в потоке.
"""
from __future__ import annotations

import contextlib
import json
import logging
from typing import Any, Callable

from core.classes.clock import utc_now
from core.classes.db import connect
from core.functions import player_hosts, site_settings
from core.functions.selfcheck.model import Group, Target
from core.functions.selfcheck.rules import REASONS

log = logging.getLogger("asoplay.selfcheck")

NAME = "selfcheck"
LOCK = "asoplay:selfcheck"
MAX_BYTES = 48 * 1024
# Пробуемые виды: Alloha не пробуем (П18 §2, А) — её документ без чужого Referer не открыть; она выключена вручную
PLAYERS = tuple(kind for kind in player_hosts.PLAYER_KINDS if kind != "alloha")
# Источники, которые дают кадры (Г, правило страницы — js/player/playback.js); AniLibria и SameBand — только m3u8.
# Дальше это решает ответ пробы, а не список
FRAMES = {"yummy_anime": True, "oldyummy": True}
KEPT = ("state", "reason", "trial", "since", "history", "auto_offs", "gives_frames")


class RowTooBig(ValueError):
    """Строка selfcheck больше MAX_BYTES — не пишется."""


def new_groups(now: int) -> dict[str, Group]:
    """Состояние по умолчанию: всё включено с now; дают ли источники кадры — по FRAMES."""
    players = {kind: Target(kind, since=now) for kind in PLAYERS}
    sources = {sid: Target(sid, since=now, gives_frames=FRAMES.get(sid, False)) for sid, _ in site_settings.SOURCES}
    return {"players": Group("players", players), "sources": Group("sources", sources)}


def encode(groups: dict[str, Group]) -> str:
    """Строка selfcheck из состояния; больше MAX_BYTES — ошибка в журнал и RowTooBig."""
    data = {"v": 1, **{what: {name: {key: getattr(target, key) for key in KEPT}
                              for name, target in group.targets.items()} for what, group in groups.items()}}
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    size = len(text.encode("utf-8"))
    if size > MAX_BYTES:
        log.error("selfcheck: строка %d байт больше %d — не пишется", size, MAX_BYTES)
        raise RowTooBig(size)
    return text


def decode(text: str | None, groups: dict[str, Group]) -> None:
    """Состояние из строки поверх групп по умолчанию: чужие цели и поля — мимо, цель с битыми полями — по умолчанию."""
    try:
        data = json.loads(text) if text else {}
    except ValueError:
        log.warning("selfcheck: строка не JSON — состояние по умолчанию")
        return
    for what, group in groups.items():
        stored = data.get(what) if isinstance(data, dict) else None
        for name, target in group.targets.items():
            item = stored.get(name) if isinstance(stored, dict) else None
            if isinstance(item, dict) and _valid(item):
                for key in KEPT:
                    setattr(target, key, item.get(key, getattr(target, key)))


def _valid(item: dict) -> bool:
    """Поля цели из строки — те, что пишет encode."""
    state, reason = item.get("state", "on"), item.get("reason")
    lists = all(isinstance(item.get(key, []), list) for key in ("history", "auto_offs"))
    flags = all(isinstance(item.get(key, False), bool) for key in ("trial", "gives_frames"))
    since = item.get("since", 0)
    return (lists and flags and isinstance(since, int) and not isinstance(since, bool)
            and (state, reason) in {("on", None), *(("off_auto", r) for r in REASONS)}
            and all(isinstance(at, int) for at in item.get("auto_offs", [])))


def read() -> str | None:
    """Строка selfcheck из базы; её нет — None."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT value FROM aviev_site_settings WHERE name = %s", (NAME,))
        row = cur.fetchone()
    return row[0] if row else None


def save(text: str, extra: Callable[[Any], None] | None = None) -> None:
    """Записать строку selfcheck: updated_by NULL — пишет автомат; extra(cur) — в той же транзакции (запись журнала
    панели у «Включить снова», commands.py): не вышла она — нет и строки."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("INSERT INTO aviev_site_settings (name, value, updated_by, updated_at) VALUES (%s, %s, NULL, %s)"
                    " ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = NULL,"
                    " updated_at = VALUES(updated_at)", (NAME, text, utc_now()))
        if extra is not None:
            extra(cur)
        conn.commit()


def take_lock() -> contextlib.ExitStack | None:
    """Замок круга: соединение держит его, пока круг не закроет стопку (close); замок у другого процесса — None."""
    stack = contextlib.ExitStack()
    try:
        conn = stack.enter_context(connect(own=True))  # своё соединение мимо пула: замок уходит вместе с ним
        cur = conn.cursor()
        cur.execute("SELECT GET_LOCK(%s, 0)", (LOCK,))
        if (cur.fetchone() or (0,))[0] == 1:
            stack.callback(_release, conn)
            return stack
    except BaseException:
        stack.close()
        raise
    stack.close()
    return None


def _release(conn: Any) -> None:
    """Снять замок круга; соединение умерло — замок снят вместе с ним."""
    try:
        conn.cursor().execute("SELECT RELEASE_LOCK(%s)", (LOCK,))
    except Exception:  # noqa: BLE001
        log.warning("selfcheck: could not release the lock %s", LOCK)
