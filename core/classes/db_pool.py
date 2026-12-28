"""
Пул соединений с базой у работающего сервера: соединение переживает вызов db.connect() и берётся снова.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Пул включает lifecycle.startup (db.pool_on), выключает lifecycle.shutdown (db.pool_off); без запуска сервера
(проверки, tools/) connect() открывает соединение на вызов. Выдача — последнее вернувшееся свободное: простаивало
больше IDLE_MAX или живёт больше LIFE_MAX — закрыть и взять следующее; простаивало больше PING_AFTER — ping без
переподключения, не ответило — закрыть. Свободных нет — новое (open). Возврат после обычного выхода из with — rollback
всегда: флаг IN_TRANS у pymysql после строк SELECT не обновляется, а снимок REPEATABLE READ и блокировки FOR UPDATE
снимает только конец транзакции. rollback не прошёл, свободных уже IDLE_KEEP или пул выключен — закрыть. Выход из
with по любому исключению (связь, SQL, HTTPException) — соединение закрывается. Сеть (ping, open, rollback, close) —
вне замка пула: замок только берёт и кладёт в список. В работе не больше IN_USE_MAX: следующий ждёт до WAIT секунд
(ждёт поток: в цикле событий connect() не зовётся), не дождался — исключение refuse() и строка WARNING не чаще раза в
WARN_EVERY со счётом отказов. Соединения с GET_LOCK в пул не идут: connect(own=True). При выключении — строка INFO
со счётчиками.
"""
from __future__ import annotations

import contextlib
import logging
import threading
import time
from typing import Any, Callable, Iterator

log = logging.getLogger("asoplay.db")

IN_USE_MAX = 16  # соединений из пула в работе на процесс
IDLE_KEEP = 4  # свободных
WAIT = 2.0  # секунд ждать места
IDLE_MAX = 60.0  # простой, после которого соединение закрывается
LIFE_MAX = 900.0  # жизнь соединения
PING_AFTER = 5.0  # простой, после которого выдача сначала пингует
WARN_EVERY = 60.0  # строка «пул занят» — не чаще
COUNTS = ("opened", "reused", "raised", "broken", "aged", "peak", "waited", "refused")


class Pool:
    """Свободные соединения процесса и места для занятых. open_conn — новое соединение (или исключение), refuse —
    исключение тому, кто не дождался места."""

    def __init__(self, open_conn: Callable[[], Any], refuse: Callable[[], Exception]) -> None:
        """Пул включён и пуст."""
        self._open, self._refuse = open_conn, refuse
        self._lock = threading.Lock()
        self._room = threading.Semaphore(IN_USE_MAX)
        self._idle: list[tuple[Any, float, float]] = []  # (соединение, открыто, вернулось) — time.monotonic()
        self._on, self._busy = True, 0
        self._warned: float | None = None
        self._quiet = 0  # отказы после последней строки WARNING
        self.counts = dict.fromkeys(COUNTS, 0)

    @contextlib.contextmanager
    def connection(self) -> Iterator[Any]:
        """Соединение на время with: свободное или новое. Обычный выход — rollback и в свободные, исключение — close."""
        if not self._room.acquire(blocking=False):
            self._add("waited")
            if not self._room.acquire(timeout=WAIT):
                self._refused()
                raise self._refuse()
        try:
            with self._lock:
                self._busy += 1
                self.counts["peak"] = max(self.counts["peak"], self._busy)
            conn, born = self._take()
            try:
                yield conn
            except BaseException:
                self._drop(conn, "raised")
                raise
            self._give_back(conn, born)
        finally:
            with self._lock:
                self._busy -= 1
            self._room.release()

    def close(self) -> None:
        """Выключить: свободные закрыть, занятые закроются при возврате; строка INFO со счётчиками."""
        with self._lock:
            self._on, idle, self._idle = False, self._idle, []
            busy, counts = self._busy, dict(self.counts)
        for conn, _born, _back in idle:
            self._drop(conn, None)
        log.info("db pool off: opened %(opened)d, reused %(reused)d, closed after an exception in the block %(raised)d,"
                 " broken %(broken)d, aged %(aged)d, peak in use %(peak)d, waited %(waited)d, refused %(refused)d,"
                 " idle closed %(idle)d, still in use %(busy)d", {**counts, "idle": len(idle), "busy": busy})

    def _take(self) -> tuple[Any, float]:
        """Последнее вернувшееся годное свободное или новое; негодные закрываются вне замка."""
        while True:
            with self._lock:
                item = self._idle.pop() if self._idle else None
            if item is None:
                break
            conn, born, back = item
            now = time.monotonic()
            if now - back > IDLE_MAX or now - born > LIFE_MAX:
                self._drop(conn, "aged")
                continue
            if now - back > PING_AFTER:
                try:
                    conn.ping(reconnect=False)
                except Exception:  # noqa: BLE001 — сервер закрыл соединение: оно не годно, берём следующее
                    self._drop(conn, "broken")
                    continue
            self._add("reused")
            return conn, born
        conn = self._open()
        self._add("opened")
        return conn, time.monotonic()

    def _give_back(self, conn: Any, born: float) -> None:
        """Обычный выход из with: rollback всегда, потом в свободные — если пул включён и свободных меньше IDLE_KEEP."""
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001 — связь оборвалась: соединение не годно
            self._drop(conn, "broken")
            return
        with self._lock:
            if self._on and len(self._idle) < IDLE_KEEP:
                self._idle.append((conn, born, time.monotonic()))
                return
        self._drop(conn, None)

    def _drop(self, conn: Any, why: str | None) -> None:
        """Закрыть соединение вне замка; why — счётчик причины (None — лишнее или пул выключен)."""
        if why:
            self._add(why)
        with contextlib.suppress(Exception):  # уже закрыто или связь оборвалась — закрывать нечего
            conn.close()

    def _add(self, name: str) -> None:
        """Счётчик name + 1."""
        with self._lock:
            self.counts[name] += 1

    def _refused(self) -> None:
        """Отказ по месту: в счёт; строка WARNING — не чаще раза в WARN_EVERY, с числом отказов с прошлой строки."""
        now = time.monotonic()
        with self._lock:
            self.counts["refused"] += 1
            self._quiet += 1
            if self._warned is not None and now - self._warned < WARN_EVERY:
                return
            quiet, self._quiet, self._warned = self._quiet, 0, now
        log.warning("db pool busy: %d connections in use for %.0f s, %d refused since the last line", IN_USE_MAX,
                    WAIT, quiet)
