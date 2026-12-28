"""
Фон живого соединения: таймеры «вышел» и конца остывания источника, сверка сессий, запуск и остановка хаба —
HubBackground, миксин Hub (core/functions/realtime.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Опроса нет: всё — события и таймеры на них. «Вышел»: пока идёт пауза человека после последней вкладки (presence.py,
GRACE), стоит его таймер на её конец, и publish сообщает друзьям и соцсети, что изменилось. Остывание источника: начало
и снятие успехом приходят от source_health (announce), конец по времени — таймером. Сверка сессий — своей задачей после
каждого снимка соцсети (snapshot_ok), а сессий одного человека — по событию client_session_ended: соцсеть закрыла его
сессию у AsoPlay (список сессий, «завершить другие», смена пароля).
"""
from __future__ import annotations

import asyncio
import logging

from core.functions import presence, sessions, source_health

log = logging.getLogger("asoplay.realtime")

# Таймеры встают на полсекунды позже конца паузы или остывания: на самой границе человек ещё «здесь», источник остывает
SLACK = 0.5


class HubBackground:
    """Фон хаба: таймеры «вышел» и конца остывания, сверка сессий, запуск и остановка.

    Миксин Hub (core/functions/realtime.py): своего состояния нет. Берёт у Hub:
    - атрибуты из Hub.__init__: _again, _check, _fades, _loop, _people, _status, by_user, conns, social;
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
        """Сверка сессий своей задачей, если прошлая не в пути: после каждого снимка соцсети (snapshot_ok) — вход,
        закрытый за время разрыва (бан, удаление, завершённая сессия), закроется и здесь."""
        if self._check is None or self._check.done():
            self._check = asyncio.create_task(self.check_sessions())

    def check_person(self, user_id: int) -> None:
        """client_session_ended: соцсеть закрыла одну из сессий человека у AsoPlay, какую — не говорит. Его сессии с
        вкладками — свежим /me каждой (бриф движку И6). Его сверка в пути — ещё одна после неё, а не вторая поверх:
        сессию могли закрыть, пока /me шёл."""
        if user_id in self._people:
            self._again.add(user_id)
        else:
            self._people[user_id] = asyncio.create_task(self._check_person(user_id))

    async def _check_person(self, user_id: int) -> None:
        """Сверка сессий человека, пока за время сверки приходят новые события о нём. 401 — вкладки сессии 4001 и
        гостем; 200, сеть или 5xx — сессия остаётся. Сбой — в журнал: её сверит следующий запрос вкладки или снимок
        соцсети."""
        try:
            while True:
                self._again.discard(user_id)
                tokens = sorted({self.conns[c].session for c in self.by_user.get(user_id, ())
                                 if c in self.conns and self.conns[c].session})
                for session in await asyncio.to_thread(sessions.closed_among, tokens, force=True):
                    await self.drop_session(session)
                if user_id not in self._again:
                    break
        except Exception:  # noqa: BLE001
            log.exception("Realtime session check of one person failed")
        finally:
            self._people.pop(user_id, None)
            self._again.discard(user_id)

    async def start(self, link: bool = True) -> None:
        """Запуск при старте сервера: цикл событий, состояние сервера и связь с соцсетью. link=False — связь позже
        (social.start на ступени «связь и задачи» замены без простоя, core/lifecycle.py)."""
        self._loop = asyncio.get_running_loop()
        self._status = self.status()
        if link:
            self.social.start()

    async def quiet(self) -> None:
        """Связь с соцсетью без переподключения, сверки сессий и таймеры «вышел» — снять; вкладки остаются. Дальше ни
        кадров соцсети, ни «ушёл». Снятые таймеры «вышел» не теряют: соцсеть при подключении получит снимок, а он
        заменяет всё."""
        await self.social.stop()
        for task in (self._check, *self._people.values()):
            if task is not None:
                task.cancel()
        self._check = None
        self._people.clear()
        self._loop = None  # дальше — ни таймеров «вышел», ни кадров из потоков
        for handle in self._fades.values():
            handle.cancel()
        self._fades.clear()

    async def stop(self) -> None:
        """Остановка: quiet и все вкладки — с кодом 1012, они переподключатся сами."""
        await self.quiet()
        # 1012 — сервер перезапускается: вкладки переподключатся сами
        for conn in list(self.conns.values()):
            await self.close(conn, 1012)
