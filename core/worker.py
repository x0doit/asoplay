"""
Ребёнок родителя (core/classes/supervisor.py): процесс приложения, который можно заменить без простоя.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

run() — вход процесса (multiprocessing spawn). Своя группа процессов: xray — в ней же, родитель убивает ребёнка
группой. SIGHUP ребёнку не страшен: заменяет родитель. prepare() — сборка приложения (core.py первым делом подгружает
.env), потом фильтры журнала — до uvicorn.Config: его настройка журнала снимает обработчики, но не фильтры логгера.
uvicorn работает на сокете родителя; «готов» — родителю по трубе, когда принимает. Слова родителя (своя труба, свой
поток):
- «уйти» (прежний процесс): задачи, пакет присутствия и связь — стоп (core/lifecycle.py leave); перестать принимать;
  родителю «отпустил» — люди с вкладками; вкладки — 1012; DRAIN с «Connection: close», в конце — обрыв потоков /player/
  (core/classes/drain.py); затем обычный shutdown uvicorn: идущие ответы — не дольше GRACE;
- «связь и задачи» (новый процесс): когда у каждого из «отпустил» вернулась вкладка или прошло PEOPLE_WAIT;
- «мост» (новый процесс): прежний вышел — xray, сторож, снять запрет.
Труба родителя кончилась (его нет) — выход.
"""
from __future__ import annotations

import asyncio
import logging
import os
import signal
import threading
import time
from typing import Any

import uvicorn

log = logging.getLogger("asoplay.reload")

GRACE = 30  # с: предел довода идущих ответов при остановке (timeout_graceful_shutdown)
DRAIN = 5.0  # с «Connection: close» после «перестаёт принимать»; в конце — обрыв потоков /player/
PEOPLE_WAIT = 5.0  # с: сколько новый процесс ждёт вкладки людей из «отпустил»


class ChildServer(uvicorn.Server):
    """uvicorn ребёнка: «готов» после старта, слова родителя — уйти, связь и задачи, мост."""

    def __init__(self, config: uvicorn.Config, hear: Any, say: Any, drain: Any, lifecycle: Any) -> None:
        """hear и say — трубы родителя; drain — обёртка ухода; lifecycle — core/lifecycle.py."""
        super().__init__(config)
        self._hear, self._say_pipe = hear, say
        self._drain, self._life = drain, lifecycle
        self._loop: asyncio.AbstractEventLoop | None = None

    async def startup(self, sockets: list | None = None) -> None:
        """Старт uvicorn; принимает — «готов» родителю и поток его слов."""
        await super().startup(sockets=sockets)
        if self.started and not self.should_exit:
            self._loop = asyncio.get_running_loop()
            threading.Thread(target=self._listen, name="asoplay-parent-words", daemon=True).start()
            self._say("ready")

    def _say(self, *word: Any) -> None:
        """Слово родителю; его нет — не важно: выйдем по концу его трубы."""
        try:
            self._say_pipe.send(word)
        except (OSError, ValueError):
            pass

    def _listen(self) -> None:
        """Поток: слова родителя — в цикл событий; конец трубы — выход. Цикл уже закрыт — процесс и так уходит."""
        while True:
            try:
                word = self._hear.recv()
            except (EOFError, OSError):
                word = None
            try:
                if word is None:
                    self._loop.call_soon_threadsafe(setattr, self, "should_exit", True)
                    return
                asyncio.run_coroutine_threadsafe(self._on_word(word), self._loop)
            except RuntimeError:
                return

    async def _on_word(self, word: tuple) -> None:
        """Слово родителя; сбой — в журнал: родитель по своим срокам решит сам."""
        try:
            if word[0] == "leave":
                await self._leave()
            elif word[0] == "link":
                await self._link(word[1])
            elif word[0] == "bridge":
                await self._life.bridge()
        except Exception:  # noqa: BLE001
            log.exception("reload step %s failed", word[0])

    async def _leave(self) -> None:
        """Уйти: задачи и связь, перестать принимать, «отпустил», вкладки 1012, DRAIN, обрыв потоков, shutdown."""
        await self._life.leave()
        self._drain.closing = True
        for server in self.servers:
            server.close()  # своя копия сокета: принимает уже новый процесс
        closed = time.monotonic()
        self._say("released", self._life.people())
        await self._life.close_tabs()
        await asyncio.sleep(max(0.0, closed + DRAIN - time.monotonic()))
        log.info("drain: %d body streams cut", self._drain.cut())
        self.should_exit = True

    async def _link(self, people: dict[int, int]) -> None:
        """Связь и задачи, когда у каждого из «отпустил» вернулась вкладка или прошло PEOPLE_WAIT."""
        start, want = time.monotonic(), set(people)
        while want - set(self._life.people()) and time.monotonic() - start < PEOPLE_WAIT:
            await asyncio.sleep(0.1)
        back = len(want & set(self._life.people()))
        await self._life.link_and_tasks()
        log.info("link and tasks started: %d of %d people back after %.1f s", back, len(want),
                 time.monotonic() - start)


def prepare(deferred: bool) -> tuple[Any, uvicorn.Config]:
    """Сборка приложения, фильтры журнала, обёртка ухода и настройки uvicorn — тем путём, что на проде."""
    # Сначала сборка приложения: core.py первым делом подгружает .env, а настройки в config читают окружение при импорте
    from core import core, lifecycle
    from core.classes import access_log, gc_watch
    from core.classes.drain import Drain
    from core.config import bind
    from core.modules.player import breaks as player_breaks
    lifecycle.deferred = deferred
    access_log.hide_people()  # до uvicorn.Config: его настройка журнала снимает обработчики, но не фильтры логгера
    player_breaks.install()  # так же: «uvicorn.error» без ERROR на обрыв источника посреди видео — INFO о нём уже есть
    gc_watch.install()  # полная сборка мусора останавливает единственный цикл событий: долгая — строкой WARNING
    drain = Drain(core.app, player_breaks.UpstreamBodyBroke)
    # Кадры вкладок — короткий JSON; ping-кадр раз в 25 секунд замечает оборванное соединение.
    # proxy_headers=False: адрес посетителя у приложения один — rate_limit.client_ip (X-Real-IP только от nginx на
    # 127.0.0.1); uvicorn не переписывает адрес соединения из X-Forwarded-For. Адреса посетителей — в журнале nginx.
    config = uvicorn.Config(drain, host=bind.host(), port=bind.port(), log_level="info", proxy_headers=False,
                            ws_max_size=64 * 1024, ws_ping_interval=25, ws_ping_timeout=20,
                            timeout_graceful_shutdown=GRACE)
    return drain, config


def run(sockets: list, hear: Any, say: Any, deferred: bool) -> None:
    """Вход процесса: группа, SIGHUP, prepare(), uvicorn на сокете родителя."""
    if hasattr(os, "setpgrp"):
        os.setpgrp()  # своя группа: родитель убивает ребёнка вместе с его xray
    if hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
    drain, config = prepare(deferred)
    from core import lifecycle
    ChildServer(config, hear, say, drain, lifecycle).run(sockets=sockets)
