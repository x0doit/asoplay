"""
Уход процесса при замене без простоя: обёртка ASGI ребёнка (core/worker.py) — «Connection: close» на
ответах и обрыв потоков видео.

Автор: Чепела Даниэль Максимович.

Режима lame duck в uvicorn 0.54 нет, поэтому он здесь. После «перестаёт принимать» (core/worker.py) closing = True:
каждый ответ уходит с «Connection: close», uvicorn закрывает соединение после него, и следующий запрос nginx идёт
новым соединением — к новому процессу. Через 5 с cut(): ответы /player/ с телом потоком (кусками, more_body) кончаются
исключением broke — worker даёт UpstreamBodyBroke, тот же путь, что обрыв источника посреди видео
(core/modules/player/breaks.py): плеер повторит запрос с Range, ERROR uvicorn о нём снимает BodyBreakFilter. Ответ, чей
send ждёт, пока браузер прочтёт буфер, тоже: его отмена здесь же переводится в broke. Прочие ответы, включая файлы
темы кусками, доводятся как были.
"""
from __future__ import annotations

import asyncio
from typing import Any, Awaitable, Callable

Message = dict[str, Any]
Send = Callable[[Message], Awaitable[None]]


class _Response:
    """Один ответ /player/ с телом потоком: кто шлёт (задача) и обрывать ли."""
    __slots__ = ("task", "sending", "cut")

    def __init__(self) -> None:
        """Ответ ещё ничего не шлёт и не оборван."""
        self.task: asyncio.Task | None = None
        self.sending = False
        self.cut = False


class Drain:
    """Обёртка ASGI: closing — «Connection: close» на каждом новом ответе; cut() — оборвать потоки /player/
    исключением broke."""

    def __init__(self, app: Callable[..., Awaitable[None]], broke: type[Exception]) -> None:
        """app — приложение; broke — исключение обрыва (у ребёнка — UpstreamBodyBroke)."""
        self.app = app
        self.broke = broke
        self.closing = False
        self._streams: set[_Response] = set()

    async def __call__(self, scope: dict[str, Any], receive: Callable[[], Awaitable[Message]], send: Send) -> None:
        """Запрос HTTP — через свой send; WebSocket и lifespan — как есть."""
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        response = _Response()
        stream = str(scope.get("path", "")).startswith("/player/")
        try:
            await self.app(scope, receive, self._send(send, response, stream))
        finally:
            self._streams.discard(response)

    def _send(self, send: Send, response: _Response, stream: bool) -> Send:
        """send ответа: заголовок «Connection: close» при уходе, учёт потока, обрыв."""
        async def guarded(message: Message) -> None:
            """send приложения: сначала проверка обрыва, потом настоящий send."""
            if response.cut:
                raise self.broke("process replaced")
            kind = message["type"]
            if kind == "http.response.start" and self.closing:
                message = {**message, "headers": [*message.get("headers", ()), (b"connection", b"close")]}
            elif kind == "http.response.body" and stream:
                if message.get("more_body"):
                    self._streams.add(response)
                else:
                    self._streams.discard(response)
            response.task, response.sending = asyncio.current_task(), True
            try:
                await send(message)
            except asyncio.CancelledError:
                if not response.cut:
                    raise
                response.task.uncancel()  # отменил cut(): это обрыв, а не остановка задачи
                raise self.broke("process replaced") from None
            finally:
                response.sending = False
        return guarded

    def cut(self) -> int:
        """Оборвать идущие потоки /player/: следующий send — broke, ждущий буфера — отменить. Ответ — сколько."""
        streams = list(self._streams)
        for response in streams:
            response.cut = True
            if response.sending and response.task is not None:
                response.task.cancel()
        return len(streams)
