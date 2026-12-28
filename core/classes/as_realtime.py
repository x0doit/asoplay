"""
Соединение сервер–сервер с realtime Anime Social (socialnetwork.local/docs/api/clients.md, раздел 9): что сообщать
соцсети и что пришло от неё — SocialLink; адрес, подключение и повторы — миксин LinkConnection
(core/classes/as_realtime_connection.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Сервер AsoPlay держит один WebSocket к realtime.url соцсети: входит ключами клиента, при каждом подключении
присылает снимок — кто сейчас на AsoPlay, что смотрит и кто скрыт, — дальше presence в момент изменения
(core/functions/realtime_presence.py, publish: видим, скрыт или ушёл). Обратно приходят события людям AsoPlay (`to`):
друг зашёл в соцсеть или вышел, изменилась дружба, страницу заблокировали — сервер раздаёт их по вкладкам этих людей.

Пока соединения нет, соцсеть узнаёт о присутствии из запасного пакета POST /clients/presence раз в минуту
(presence_batch.report_once); после переподключения снимок заменяет всё, что она знала.

По этому же соединению идут события просмотра (раздел 14): кадры events шлёт core/functions/as_events_sender.py
через send(), а ответы events_ok / events_error и смену соединения (ready, closed) получает его on_events.
"""
from __future__ import annotations

import asyncio
import concurrent.futures
import json
import logging
import time
from typing import Any, Awaitable, Callable

import websockets

from core.classes.as_realtime_connection import LinkConnection

log = logging.getLogger("asoplay.as_realtime")

MAX_QUEUE = 10_000


class SocialLink(LinkConnection):
    """Одно соединение AsoPlay с realtime соцсети; адрес, вход и повторы — LinkConnection. snapshot() — кто сейчас на
    AsoPlay (тело пакета presence); on_event(name, data, to) — событие людям AsoPlay."""
    def __init__(self, snapshot: Callable[[], Awaitable[dict[str, Any]]],
                 on_event: Callable[[str, dict[str, Any], list[int]], Awaitable[None]],
                 connect: Callable[..., Any] = websockets.connect):
        """snapshot — кто сейчас на AsoPlay (соцсети при каждом подключении), on_event — куда отдавать её события;
        connect — подключение (в проверках — своё)."""
        self._snapshot = snapshot
        self._on_event = on_event
        self._connect = connect
        self._queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(MAX_QUEUE)
        self._task: asyncio.Task | None = None
        self.connected = False
        self.url = ""
        # Соцсеть приняла вход (ready) на соединении номер generation; on_events — кому отдавать ответы на кадры
        # events и смену соединения
        self.ready = False
        self.generation = 0
        self.on_events: Callable[[dict[str, Any]], None] | None = None
        # Адрес realtime запоминается; запрос /system/config — в своём потоке: общий пул могут занять другие,
        # и переподключение ждало бы молча
        self._url_at = 0.0
        self._url_pool: concurrent.futures.ThreadPoolExecutor | None = None
        self._deadline: asyncio.Timeout | None = None
        self._down_since = time.monotonic()
        self._down_logged = float("-inf")  # не 0: monotonic() считает от загрузки машины

    # ----- что сообщать соцсети -----
    def presence(self, user_id: int, online: bool, watching: dict[str, str] | None, hidden: bool = False) -> None:
        """Изменилось, что соцсеть должна знать о человеке: видим (со «смотрит»), скрыт (hidden — без «смотрит»)
        или ушёл. Без соединения кадр не нужен: при переподключении уйдёт снимок."""
        if not self.connected:
            return
        frame: dict[str, Any] = {"type": "presence", "user_id": user_id, "online": online}
        if online and hidden:
            frame["hidden"] = True
        elif online:
            frame["watching"] = watching
        try:
            self._queue.put_nowait(frame)
        except asyncio.QueueFull:
            log.warning("Anime Social realtime queue is full; the next snapshot will catch up")

    def send(self, frame: dict[str, Any]) -> bool:
        """Кадр соцсети (события просмотра) по живому соединению. False — соединения нет или очередь полна: кадр не
        ушёл, отправитель повторит после переподключения."""
        if not self.ready:
            return False
        try:
            self._queue.put_nowait(frame)
        except asyncio.QueueFull:
            return False
        return True

    def _notify(self, frame: dict[str, Any]) -> None:
        """Ответ на кадр events или смена соединения — отправителю событий."""
        if self.on_events is not None:
            try:
                self.on_events(frame)
            except Exception:  # noqa: BLE001 — отправитель не должен рвать соединение
                log.exception("Could not pass an Anime Social events answer")

    # ----- что пришло от соцсети -----
    async def _handle(self, message: Any) -> str | None:
        """Кадр соцсети: error — конец соединения (invalid_client или closed), ready — в журнал, snapshot_ok — в журнал
        и хабу (снимок принят: догнать пропущенное), event — людям AsoPlay. None — соединение продолжается."""
        try:
            frame = json.loads(message)
        except (TypeError, ValueError):
            return None
        if not isinstance(frame, dict):
            return None
        kind = frame.get("type")
        if kind == "error":
            log.error("Anime Social realtime refused AsoPlay: %s", frame.get("code"))
            return "invalid_client" if frame.get("code") == "invalid_client" else "closed"
        if kind == "ready":
            log.info("Connected to Anime Social realtime at %s", self.url)
            if self._deadline is not None:
                self._deadline.reschedule(None)  # вошли — у живого соединения срока нет
            self.generation += 1
            self.ready = True
            self._notify({"type": "ready", "generation": self.generation})
        elif kind in ("events_ok", "events_error"):
            self._notify(frame)
        elif kind == "snapshot_ok":
            log.info("Anime Social realtime snapshot: %s accepted, %s hidden, %s ignored", frame.get("accepted"),
                     frame.get("hidden"), frame.get("ignored"))
            await self._deliver("snapshot_ok", {}, [])  # соцсеть снова знает, кто «здесь»: хабу — догнать пропущенное
        elif kind == "warning":
            log.debug("Anime Social realtime warning: %s for %s", frame.get("code"), frame.get("user_id"))
        elif kind == "event":
            to = [int(u) for u in frame.get("to") or [] if isinstance(u, int) and not isinstance(u, bool)]
            data = frame.get("data") if isinstance(frame.get("data"), dict) else {}
            await self._deliver(str(frame.get("event") or ""), data, to)
        return None

    async def _deliver(self, name: str, data: dict[str, Any], to: list[int]) -> None:
        """Событие хабу (событие соцсети или snapshot_ok); одно сломанное событие не рвёт соединение."""
        try:
            await self._on_event(name, data, to)
        except Exception:  # noqa: BLE001
            log.exception("Could not deliver an Anime Social realtime event")

    # ----- запуск и остановка -----
    def start(self) -> None:
        """Запустить соединение с realtime соцсети, если оно ещё не запущено."""
        if self._task is None:
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        """Остановить соединение."""
        if self._task is not None:
            self._task.cancel()
            self._task = None
        self.connected = False
        if self._url_pool is not None:
            self._url_pool.shutdown(wait=False)  # поток адреса не остаётся после остановки
            self._url_pool = None
