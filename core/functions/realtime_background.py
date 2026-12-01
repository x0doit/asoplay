"""
Фон живого соединения: «вышел» по истечении паузы, состояние сервера, сверка сессий, запуск и остановка хаба —
HubBackground, миксин Hub (core/functions/realtime.py).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Раз в SWEEP_EVERY секунд — sweep: «вышел» тем, у кого истекла пауза, и состояние сервера вкладкам, если оно
поменялось; раз в SESSION_CHECK_EVERY — сверка сессий своей задачей.
"""
from __future__ import annotations

import asyncio
import logging

from core.functions import sessions

log = logging.getLogger("asoplay.realtime")

SWEEP_EVERY = 5
# Раз в 5 минут — сверка сессий: выход в другой вкладке или с другого устройства закрывает соединение
SESSION_CHECK_EVERY = 300


class HubBackground:
    """Фон хаба: проход sweep, сверка сессий, запуск и остановка.

    Миксин Hub (core/functions/realtime.py): своего состояния нет. Берёт у Hub:
    - атрибуты из Hub.__init__: _check, _clock, _loop, _status, _task, conns, social;
    - методы Hub: close, drop_session; HubPresence: publish, stale_presence; HubSocial: broadcast_status, status."""
    # ----- фон: «вышел» по истечении паузы, состояние сервера, сверка сессий -----
    async def sweep(self) -> None:
        """«Вышел» тем, у кого истекла пауза (и с экрана — для колокольчика), и состояние сервера, если поменялось."""
        for user_id in self.stale_presence():  # видимые с истекшей паузой и скрытые без вкладок дольше GRACE
            await self.publish(user_id)
        await self.broadcast_status()

    async def check_sessions(self) -> None:
        """Сверка сессий: закрытая в другой вкладке или на другом устройстве — её вкладки переподключаются гостями.
        Своей задачей, мимо цикла хаба: в сеть — только сессии с устаревшей памятью (sessions.closed_among)."""
        try:
            tokens = sorted({c.session for c in self.conns.values() if c.session})
            for session in await asyncio.to_thread(sessions.closed_among, tokens):
                await self.drop_session(session)
        except Exception:  # noqa: BLE001 — следующая сверка всё равно будет
            log.exception("Realtime session check failed")

    async def _loop_forever(self) -> None:
        """Фон хаба: sweep раз в SWEEP_EVERY секунд, сверка сессий раз в SESSION_CHECK_EVERY; сбой — в журнал."""
        last_check = self._clock()
        while True:
            await asyncio.sleep(SWEEP_EVERY)
            try:
                await self.sweep()
                if self._clock() - last_check >= SESSION_CHECK_EVERY and (self._check is None or self._check.done()):
                    last_check = self._clock()
                    self._check = asyncio.create_task(self.check_sessions())
            except Exception:  # noqa: BLE001 — следующий проход всё равно будет
                log.exception("Realtime sweep failed")

    async def start(self) -> None:
        """Запуск при старте сервера: цикл событий, состояние сервера, фон и связь с соцсетью."""
        self._loop = asyncio.get_running_loop()
        self._status = self.status()
        if self._task is None:
            self._task = asyncio.create_task(self._loop_forever())
        self.social.start()

    async def stop(self) -> None:
        """Остановка: связь с соцсетью, фон, сверка сессий и все вкладки — с кодом 1012, они переподключатся сами."""
        await self.social.stop()
        for task in (self._task, self._check):
            if task is not None:
                task.cancel()
        self._task = self._check = None
        # 1012 — сервер перезапускается: вкладки переподключатся сами
        for conn in list(self.conns.values()):
            await self.close(conn, 1012)
        self._loop = None
