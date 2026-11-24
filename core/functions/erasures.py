"""
Проход стирания тех, кого Anime Social удалила насовсем (clients.md §18): список GET /clients/erasures, сверка
страницы (GET /users?ids= — заглушка §18) и стирание по решениям core/functions/erasure_rules.py. Когда —
erasure_schedule.py.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Записи {id, user_id, erased} — ключами клиента, по PAGE, по порядку id. Проход по курсору (after = курсор, строка
erasures в aviev_cursors): курсор двигается в транзакции человека, вместе со стиранием, и только растёт (GREATEST).
Полный проход (after = 0, всё окно соцсети — 180 дней) курсор не трогает: повтор безвреден, а так стираются и записи
за курсором, ушедшим вперёд, и строки запроса в пути, если повтор через REPEAT не прошёл. На человека — одна
транзакция и один commit. Стоп без сдвига курсора: испорченная запись (ERROR с её id), человек, которого соцсеть ещё
отдаёт или не назвала (не заглушка §18: стирание необратимо, ERROR), полная страница без записей после after (ERROR:
по кругу не ходим), соцсеть не ответила, сбой базы (откат человека, исключение наверх), остановка сервера. Живые
сессии у стёртого — после commit его вкладки закрываются (sessions.on_closed: 4001 без причины), память о нём
забывается, а через REPEAT секунд те же DELETE повторяются. Жалобы без автора — панели кадр admin_changed {tab:
"reports"} (§16; announce_reports связывает realtime.py), и при сбое базы после них. Два процесса разводит GET_LOCK.
В журнал — только числа и id записей стирания у соцсети, не id людей.
"""
from __future__ import annotations

import contextlib
import logging
import threading
from typing import Any, Callable

from core.classes import accounts, as_api
from core.classes.clock import utc_now
from core.classes.db import connect
from core.functions import friends, session_people, sessions
from core.functions.daily_slots import BUSY
from core.functions.erasure_rules import WITHOUT_AUTHOR, erase_person

log = logging.getLogger("asoplay.erasures")

NAME = "erasures"
PAGE = 500     # не больше 1000: страница сверяется одним GET /users?ids=
REPEAT = 5.0   # секунд до повтора DELETE у того, у кого были живые сессии
_stop = threading.Event()
# Задаёт core/functions/realtime.py: панели — кадр admin_changed {tab: "reports"} из любого потока (§16); не связан —
# кадра нет. Стирание ниже realtime: связь — снаружи, а не импортом
announce_reports: Callable[[], None] | None = None


class _Halt(Exception):
    """Проход встаёт без сдвига курсора: соцсеть не ответила о списке или о людях страницы."""


def _records(items: list[Any], after: int) -> tuple[list[tuple[int, int]], str | None]:
    """Записи после after по порядку id и что не так с первой испорченной (дальше неё не идём). Записи не дальше
    after уже стёрты — мимо."""
    if any(not isinstance(i, dict) or type(i.get("id")) is not int or i["id"] < 1 for i in items):
        return [], "(no valid id)"  # где она в порядке — не знаем: страница целиком ждёт
    good = []
    for record, user_id in sorted((i["id"], i.get("user_id")) for i in items if i["id"] > after):
        if type(user_id) is not int or user_id < 1:
            return good, str(record)
        good.append((record, user_id))
    return good, None


def _confirmed(good: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Записи страницы, чьих людей соцсеть уже отдаёт заглушкой §18 (deactivated "deleted", deleted не true): по порядку
    до первой, чьего человека она ещё отдаёт или не назвала, — дальше неё не идём (ERROR). Одна сверка на страницу:
    GET /users?ids= (до 1000 id); не ответила — _Halt, со страницы не стёрт никто."""
    if not good:
        return []
    try:
        answer = as_api.call("GET", "/users?ids=" + ",".join(str(user_id) for _, user_id in good))
    except as_api.ASApiError as exc:
        raise _Halt(f"the social network did not answer about records {good[0][0]}–{good[-1][0]} "
                    f"({exc.status} {exc.code})") from None
    items = answer.get("items") if isinstance(answer, dict) else None
    items = items if isinstance(items, list) else []
    people = {i["id"]: i for i in items if isinstance(i, dict) and type(i.get("id")) is int}
    for n, (record, user_id) in enumerate(good):
        person = people.get(user_id)
        if person is None or person.get("deactivated") != "deleted" or person.get("deleted") is True:
            log.error("Erasure record %s: the social network %s — nothing erased, stopped", record,
                      "did not name the person" if person is None else "still has the person")
            return good[:n]
    return good


def _live_left(user_id: int, tokens: list[str]) -> None:
    """У стёртого остались живые сессии: вкладки закрыть, память забыть, через REPEAT секунд стереть ещё раз."""
    for token in tokens:
        if sessions.on_closed is not None:
            sessions.on_closed(token, "")
    session_people.forget_user(user_id)
    accounts.forget(user_id)
    friends.forget_friends(user_id)
    timer = threading.Timer(REPEAT, _repeat, (user_id,))
    timer.daemon = True
    timer.start()


def _repeat(user_id: int) -> None:
    """Второе стирание того, у кого были сессии: строки, записанные запросом в пути. Курсор не трогает."""
    try:
        with connect() as conn:
            counts, _ = erase_person(conn.cursor(), user_id, utc_now())
            conn.commit()
        log.info("Erasure repeat: %s rows more", sum(counts.values()))
    except Exception as exc:  # noqa: BLE001 — строки запроса в пути доберёт суточный полный проход
        log.warning("Erasure repeat failed: %s", type(exc).__name__)


def _erase(conn: Any, record: int, user_id: int, full: bool) -> dict[str, int]:
    """Один человек — одна транзакция: стирание и (в проходе по курсору) курсор, commit; сбой — откат и наверх."""
    cur = conn.cursor()
    try:
        counts, tokens = erase_person(cur, user_id, utc_now())
        if not full:
            cur.execute("INSERT INTO `aviev_cursors` (`name`, `value`, `updated_at`) VALUES (%s, %s, %s)"
                        " ON DUPLICATE KEY UPDATE `value` = GREATEST(`value`, VALUES(`value`)),"
                        " `updated_at` = VALUES(`updated_at`)", (NAME, record, utc_now()))
        conn.commit()
    except Exception as exc:
        conn.rollback()
        log.warning("Erasure stopped at record %s: %s", record, type(exc).__name__)
        raise
    if tokens:
        _live_left(user_id, tokens)
    return counts


def _walk(conn: Any, full: bool, at: dict[str, Any]) -> None:
    """Страницы списка после at["after"]: каждого проверить и стереть; в at — докуда дошли, сколько людей и строк,
    кончился ли список. Стоп без сдвига курсора — выход или _Halt."""
    while not _stop.is_set():
        try:
            page = as_api.call("GET", f"/clients/erasures?after={at['after']}&limit={PAGE}")
        except as_api.ASApiError as exc:
            raise _Halt(f"the social network did not answer ({exc.status} {exc.code})") from None
        items = page.get("items") if isinstance(page, dict) else None
        good, broken = _records(items if isinstance(items, list) else [None], at["after"])
        before, confirmed = at["after"], _confirmed(good)
        for record, user_id in confirmed:
            if _stop.is_set():
                return
            for what, n in _erase(conn, record, user_id, full).items():
                at["rows"][what] = at["rows"].get(what, 0) + n
            at["after"], at["people"] = record, at["people"] + 1
        if _stop.is_set() or len(confirmed) < len(good):  # человек ещё есть у соцсети — ERROR уже в журнале
            return
        if broken is not None:
            log.error("Erasure record %s is broken: stopped", broken)
            return
        if len(items) < PAGE:  # сырая страница неполная — список кончился
            at["complete"] = True
            return
        if at["after"] == before:  # полная страница, а после after ничего: по кругу не ходим
            log.error("Erasure list gave a full page with nothing after record %s: stopped", before)
            return


def _log_pass(at: dict[str, Any], full: bool) -> None:
    """Итог прохода — в журнал: числа и курсор, не люди (молча — если стирать было некого и список кончился); жалобы
    без автора — кадр панели."""
    if at["people"] or not at["complete"]:
        log.info("Erasures%s: %s people, rows: %s; cursor %s → %s%s", " (full)" if full else "", at["people"],
                 ", ".join(f"{what} {n}" for what, n in at["rows"].items()) or "none", at["start"],
                 at["start"] if full else at["after"], "" if at["complete"] else "; stopped before the end")
    if any(at["rows"].get(what) for what in WITHOUT_AUTHOR.values()) and announce_reports is not None:
        announce_reports()


def run_pass(full: bool = False) -> dict[str, Any] | str:
    """Проход: по курсору или полный (full — после 0, курсор не трогает). BUSY — идёт в другом процессе; иначе итог:
    people, rows по спискам, cursor (до, после) и complete — дошёл ли до конца списка. Сбой базы — исключение (итог
    стёртых до него — в журнал всё равно)."""
    at: dict[str, Any] = {"start": 0, "after": 0, "people": 0, "rows": {}, "complete": False}
    lock = f"asoplay:{NAME}"
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT GET_LOCK(%s, 0)", (lock,))
        if (cur.fetchone() or (0,))[0] != 1:
            return BUSY
        try:
            cur.execute("SELECT `value` FROM `aviev_cursors` WHERE `name` = %s", (NAME,))
            row = cur.fetchone()
            at["start"] = int(row[0]) if row else 0
            at["after"] = 0 if full else at["start"]
            _walk(conn, full, at)
        except _Halt as halt:
            log.info("Erasures halted: %s", halt)
        finally:
            with contextlib.suppress(Exception):  # соединение умерло — замок снят вместе с ним
                cur.execute("SELECT RELEASE_LOCK(%s)", (lock,))
            _log_pass(at, full)
    return {"people": at["people"], "rows": at["rows"], "cursor": (at["start"], at["start"] if full else at["after"]),
            "complete": at["complete"]}
