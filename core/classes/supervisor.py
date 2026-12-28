"""
Родитель сервера: держит порт и по SIGHUP меняет процесс приложения без простоя.

Автор: Чепела Даниэль Максимович.

python -m core (core/__main__.py) — родитель. Он один раз открывает адрес (core/config/bind.py, bind_socket) и
держит сокет до остановки службы; приложение работает в ребёнке (core/worker.py, multiprocessing spawn, сокет
передаётся ребёнку, как у workers uvicorn). Очередь у сокета одна: соединение примет тот, кто принимает. Сам родитель
приложение не импортирует. Замена (SIGHUP; на Windows сигнала нет — reload_wanted = True из другого потока),
A — прежний ребёнок, B — новый:
1. B стартует с отложенными связью, задачами и мостом. Не «готов» за READY_WAIT или вышел — B убит группой, A
   работает дальше: «reload aborted».
2. A — «уйти»; нет «отпустил» за RELEASE_WAIT — A убит группой.
3. B — «связь и задачи» с людьми из «отпустил»; A вышел сам или убит через EXIT_WAIT после «уйти» — B «мост».
4. Журнал: «… leaves» — момент «уйти» (T0 проверки клиента), «reload done: child <pid B>, A exited|killed after X s».
SIGTERM и SIGINT (или stopping = True) — детям SIGTERM (systemd шлёт его всей службе сам) и конец трубы слов, родитель
ждёт их выхода. Ребёнок вышел сам или умер посреди замены — родитель выходит с ошибкой, дальше Restart=always, как
раньше.
"""
from __future__ import annotations

import logging
import multiprocessing
import multiprocessing.connection as mpc
import os
import signal
import socket
import time
from typing import Any, Callable

from core.config import bind

log = logging.getLogger("asoplay.reload")

READY_WAIT = 60.0  # с на «готов» нового процесса (по журналу старт 3–4 с)
RELEASE_WAIT = 10.0  # с на «отпустил» прежнего
EXIT_WAIT = 40.0  # с после «уйти»: GRACE ребёнка (30 с, core/worker.py) и 10 с на остановку; TimeoutStop — 90 с
TICK = 0.2


def bind_socket(host: str, port: int) -> socket.socket:
    """Адрес — один раз на всю службу, как uvicorn.Config.bind_socket (listen — у ребёнка, в create_server), но
    SO_REUSEADDR только на POSIX, как у asyncio: на Windows он пустил бы второй сервер на занятый порт."""
    sock = socket.socket(socket.AF_INET6 if ":" in host else socket.AF_INET)
    if os.name == "posix":
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((host, port))
    sock.set_inheritable(True)
    return sock


class Crashed(Exception):
    """Ребёнок вышел, когда его не просили: дальше — выход родителя с ошибкой."""


class Child:
    """Ребёнок: процесс и две трубы — слова родителя и ответы ребёнка."""

    def __init__(self, target: Callable[..., None], sock: Any, deferred: bool) -> None:
        """Запустить ребёнка: target(сокеты, труба слов родителя, труба ответов, deferred)."""
        ctx = multiprocessing.get_context("spawn")
        hear, self.to = ctx.Pipe(duplex=False)
        self.said, say = ctx.Pipe(duplex=False)
        self.proc = ctx.Process(target=target, args=([sock], hear, say, deferred), name="asoplay-child")
        self.proc.start()
        hear.close()  # концы ребёнка — у него
        say.close()
        self.pid = self.proc.pid

    def tell(self, *word: Any) -> None:
        """Слово ребёнку; его уже нет — не важно."""
        try:
            self.to.send(word)
        except (OSError, ValueError):
            pass

    def kill(self) -> None:
        """Убить ребёнка группой (с его xray) и дождаться."""
        try:
            os.killpg(self.pid, signal.SIGKILL)
        except (AttributeError, OSError):
            self.proc.kill()  # Windows или группа ещё не создана
        self.proc.join(5)


class Supervisor:
    """Родитель: сокет, текущий ребёнок, замена по SIGHUP, остановка по SIGTERM и SIGINT."""

    def __init__(self, target: Callable[..., None]) -> None:
        """target — вход ребёнка (core/worker.py, run)."""
        self.target = target
        self.sock: Any = None
        self.child: Child | None = None
        self.children: list[Child] = []
        self.reload_wanted = False
        self.stopping = False

    def _spawn(self, deferred: bool) -> Child:
        """Новый ребёнок — в список живых."""
        child = Child(self.target, self.sock, deferred)
        self.children.append(child)
        return child

    def _signal(self, signum: int, _frame: Any) -> None:
        """SIGHUP — замена на следующем шаге цикла; SIGTERM и SIGINT — остановка."""
        if signum == getattr(signal, "SIGHUP", None):
            self.reload_wanted = True
        else:
            self.stopping = True

    def serve(self) -> int:
        """Сокет, первый ребёнок, цикл: замена, выход ребёнка, остановка. Код выхода — systemd."""
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
        host, port = bind.host(), bind.port()
        self.sock = bind_socket(host, port)
        for name in ("SIGHUP", "SIGTERM", "SIGINT"):
            if hasattr(signal, name):
                signal.signal(getattr(signal, name), self._signal)
        log.info("reload parent %d holds %s:%d; SIGHUP replaces the child", os.getpid(), host, port)
        self.child = self._spawn(deferred=False)
        try:
            while not self.stopping:
                if self.reload_wanted:
                    self.reload_wanted = False
                    self.reload()
                    continue
                self._wait([self.child], None, TICK)
        except Crashed as exc:
            log.error("child %s exited on its own; the parent exits", exc)
            for child in self.children:
                child.kill()
            return 1
        for child in self.children:
            if os.name == "posix" and child.proc.is_alive():
                os.kill(child.pid, signal.SIGTERM)  # Ctrl+C в терминале доходит только до группы родителя
            child.to.close()  # конец трубы слов: ребёнок выходит и сам (core/worker.py)
        for child in self.children:
            child.proc.join()
        return 0

    def _wait(self, watched: list[Child], listen: Child | None, timeout: float) -> tuple | None:
        """Ждать слова от listen не дольше timeout; ребёнок из watched вышел — Crashed. Ответ — слово или None."""
        ready = mpc.wait([*(c.proc.sentinel for c in watched), *([listen.said] if listen else [])], timeout)
        if listen is not None and listen.said in ready:
            try:
                return listen.said.recv()
            except (EOFError, OSError):
                pass
        for child in watched:
            if not child.proc.is_alive() and not self.stopping:
                raise Crashed(child.pid)
        return None

    def _word(self, child: Child, name: str, timeout: float, watched: list[Child]) -> tuple | None:
        """Слово name от child не дольше timeout; child вышел или остановка — None."""
        deadline = time.monotonic() + timeout
        while not self.stopping and child.proc.is_alive():
            left = deadline - time.monotonic()
            if left <= 0:
                return None
            word = self._wait(watched, child, min(left, TICK))
            if word and word[0] == name:
                return word
        return None

    def reload(self) -> None:
        """Замена: B — «готов», A — «уйти» и «отпустил», B — связь и задачи, A вышел, B — мост."""
        a, started = self.child, time.monotonic()
        b = self._spawn(deferred=True)
        log.info("reload: child %d starts next to child %d", b.pid, a.pid)
        if self._word(b, "ready", READY_WAIT, [a]) is None:
            if self.stopping:
                return
            b.kill()
            self.children.remove(b)
            log.error("reload aborted: child %d not ready (exit code %s); child %d stays", b.pid, b.proc.exitcode,
                      a.pid)
            return
        log.info("reload: child %d ready after %.1f s, child %d leaves", b.pid, time.monotonic() - started, a.pid)
        a.tell("leave")
        left_at, killed = time.monotonic(), False
        released = self._word(a, "released", RELEASE_WAIT, [b])
        if self.stopping:
            return  # остановка: SIGTERM у обоих, родитель ждёт их выхода
        if released is None and a.proc.is_alive():
            a.kill()
            killed = True
        b.tell("link", released[1] if released else {})
        while a.proc.is_alive() and not self.stopping and time.monotonic() - left_at < EXIT_WAIT:
            self._wait([b], None, TICK)
        if self.stopping:
            return
        if a.proc.is_alive():
            a.kill()
            killed = True
        self.children.remove(a)
        self.child = b
        b.tell("bridge")
        log.info("reload done: child %d, A %s after %.1f s", b.pid, "killed" if killed else "exited",
                 time.monotonic() - left_at)
