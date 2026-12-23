"""
Фон живого соединения: таймеры «вышел» и конца остывания источника, сверка сессий, запуск и остановка хаба —
HubBackground, миксин Hub (core/functions/realtime.py).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Опроса нет: всё — события и таймеры на них. «Вышел»: пока идёт пауза человека после последней вкладки (presence.py,
GRACE), стоит его таймер на её конец, и publish сообщает друзьям и соцсети, что изменилось. Остывание источника: начало
и снятие успехом приходят от source_health (announce), конец по времени — таймером. Сверка сессий — своей задачей раз в
SESSION_CHECK_EVERY и после каждого снимка соцсети (snapshot_ok).
"""
from __future__ import annotations

import asyncio
import logging

from core.functions import presence, sessions, source_health

log = logging.getLogger("asoplay.realtime")

# Таймеры встают на полсекунды позже конца паузы или остывания: на самой границе человек ещё «здесь», источник остывает
SLACK = 0.5
# Раз в 5 минут — сверка сессий: выход в другой вкладке или с другого устройства закрывает соединение. Страховка, пока
# соцсеть не шлёт события о завершённых сессиях клиента (clients.md, §6)
SESSION_CHECK_EVERY = 300


class HubBackground:
    """Фон хаба: таймеры «вышел» и конца остывания, сверка сессий, запуск и остановка.

    Миксин Hub (core/functions/realtime.py): своего состояния нет. Берёт у Hub:
    - атрибуты из Hub.__init__: _check, _fades, _loop, _status, _task, conns, social;
    - методы Hub: close, drop_session, spawn; HubPresence: publish; HubSocial: later_from_thread, status,
      status_changed_from_thread."""
    # ----- «вышел» по концу паузы -----
    def arm_fade(self, user_id: int) -> None:
        """Таймер «вышел»: идёт пауза человека (presence.pause_left) — publish через SLACK после её конца, прежний
        таймер снимается; паузы нет или хаб не запущен — таймера нет. Зовёт publish при каждом изменении человека."""
        handle = self._fades.pop(user_id, None)
        if handle is not None:
            handle.cancel()
        left = presence.presence.pause_left(user_id)
        if left is not None and self._loop is not None:
            self._fades[user_id] = asyncio.get_running_loop().call_later(left + SLACK, self._fade_due, user_id)

    def _fade_due(self, user_id: int) -> None:
        """Пауза кончилась: publish своей задачей — он же поставит таймер, если идёт вторая пауза («рядом»)."""
        self._fades.pop(user_id, None)
        self.spawn(self._fade(user_id))

    async def _fade(self, user_id: int) -> None:
        """publish по концу паузы; сбой — в журнал: присутствие поправит следующий кадр человека."""
        try:
            await self.publish(user_id)
        except Exception:  # noqa: BLE001
            log.exception("Realtime presence timer failed")

    # ----- остывание источника -----
    def cooling_changed(self, source: str) -> None:
        """Из любого потока (source_health.announce): источник начал остывать или успех снял остывание — состояние
        вкладкам сразу (кадр — только при отличии); пока остывает — ещё раз через SLACK после конца остывания, а
        продлили — проверка встанет снова. Сбой — в журнал: запрос, отметивший источник, не страдает."""
        try:
            self.status_changed_from_thread()
            if not source_health.is_available(source):
                self.later_from_thread(source_health.cooldown_remaining(source) + SLACK, self.cooling_changed, source)
        except Exception:  # noqa: BLE001
            log.exception("Could not tell the tabs about source cooling")

    # ----- сверка сессий -----
    async def check_sessions(self) -> None:
        """Сверка сессий: закрытая в другой вкладке или на другом устройстве — её вкладки переподключаются гостями.
        Своей задачей, мимо цикла хаба: в сеть — только сессии с устаревшей памятью (sessions.closed_among)."""
        try:
            tokens = sorted({c.session for c in self.conns.values() if c.session})
            for session in await asyncio.to_thread(sessions.closed_among, tokens):
                await self.drop_session(session)
        except Exception:  # noqa: BLE001 — следующая сверка всё равно будет
            log.exception("Realtime session check failed")

    def check_soon(self) -> None:
        """Сверка сессий своей задачей, если прошлая не в пути: раз в SESSION_CHECK_EVERY и после каждого снимка
        соцсети (snapshot_ok) — вход, закрытый за время разрыва (бан, удаление), закроется и здесь."""
        if self._check is None or self._check.done():
            self._check = asyncio.create_task(self.check_sessions())

    async def _check_forever(self) -> None:
        """Сверка сессий раз в SESSION_CHECK_EVERY."""
        while True:
            await asyncio.sleep(SESSION_CHECK_EVERY)
            self.check_soon()

    async def start(self) -> None:
        """Запуск при старте сервера: цикл событий, состояние сервера, сверка сессий и связь с соцсетью."""
        self._loop = asyncio.get_running_loop()
        self._status = self.status()
        if self._task is None:
            self._task = asyncio.create_task(self._check_forever())
        self.social.start()

    async def stop(self) -> None:
        """Остановка: связь с соцсетью, сверка сессий, таймеры «вышел» и все вкладки — с кодом 1012, они переподключатся
        сами. Снятые таймеры «вышел» не теряют: соцсеть при подключении получит снимок, а он заменяет всё."""
        await self.social.stop()
        for task in (self._task, self._check):
            if task is not None:
                task.cancel()
        self._task = self._check = None
        self._loop = None  # дальше — ни таймеров «вышел», ни кадров из потоков
        for handle in self._fades.values():
            handle.cancel()
        self._fades.clear()
        # 1012 — сервер перезапускается: вкладки переподключатся сами
        for conn in list(self.conns.values()):
            await self.close(conn, 1012)
