"""
Живое соединение вкладок с AsoPlay: хаб соединений — его состояние, отправка и закрытие, функции модуля для потоков.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Hub собран из шести частей: состояние (Hub.__init__), отправка и закрытие — здесь; вкладки и их кадры — HubTabs
(core/functions/realtime_tabs.py), фон, запуск и остановка — HubBackground (realtime_background.py), присутствие
друзьям — HubPresence (realtime_presence.py), соцсеть и состояние сервера — HubSocial (realtime_social.py), ветки
комментариев — HubComments (realtime_comments.py). Маршрут /ws и протокол кадров — core/api/sections/realtime.py. Из
обычных обработчиков (потоков) хаб зовут функции модуля: privacy_changed, status_changed, lists_changed,
account_changed, drop_session.
"""
from __future__ import annotations

import asyncio
import itertools
import time
from typing import Any, Callable

from core.classes import as_realtime
from core.functions import friends as friend_data, presence_batch, privacy as privacy_rules, sessions, video_reports
from core.functions.realtime_background import HubBackground
from core.functions.realtime_comments import HubComments
from core.functions.realtime_presence import HubPresence
from core.functions.realtime_social import HubSocial
from core.functions.realtime_tabs import Conn, HubTabs

SEND_TIMEOUT = 5


class SessionUnknown(Exception):
    """Сессию сейчас не проверить: база недоступна или соцсеть не ответила, а памяти нет. Это не «гость»: гостевой hello
    вкладка вошедшего считает концом входа (js/account.js), поэтому такую вкладку не подключают вовсе — повтор позже."""


def session_user(session: str, ip: str = "", user_agent: str = "") -> dict[str, Any] | None:
    """Человек по сессии AsoPlay или None: сессии нет, она закрыта или истекла — тогда гость. Проверить сейчас нельзя
    (sessions.session_state: «не знаем», или любой другой сбой) — SessionUnknown. ip и user_agent — живые адрес и
    браузер вкладки (соцсети — для её лимитов)."""
    if not session:
        return None
    try:
        user, unsure = sessions.session_state(session, ip, user_agent)
    except Exception as exc:  # noqa: BLE001 — сбой проверки: не «гость», а «не знаем»
        raise SessionUnknown() from exc
    if unsure:
        raise SessionUnknown()
    return user


class Hub(HubTabs, HubBackground, HubPresence, HubSocial, HubComments):
    """Живые соединения вкладок: состояние, отправка и закрытие. Вкладки и кадры — HubTabs (realtime_tabs.py), фон —
    HubBackground (realtime_background.py), присутствие друзьям — HubPresence (realtime_presence.py), соцсеть и
    состояние сервера — HubSocial (realtime_social.py), ветки комментариев — HubComments (realtime_comments.py)."""
    def __init__(self, clock: Callable[[], float] = time.monotonic):
        """Пустой хаб: соединения, друзья тех, кто на сайте, что им уже сообщено, кеши и связь с realtime соцсети."""
        self._clock = clock
        self._ids = itertools.count(1)
        self.conns: dict[int, Conn] = {}
        self.by_user: dict[int, set[int]] = {}
        self.guests_by_ip: dict[str, int] = {}
        self.by_object: dict[str, set[int]] = {}  # ветка комментариев → вкладки
        # Друзья тех, кто на сайте, и обратный указатель: о ком кому сообщать
        self.friends: dict[int, frozenset[int]] = {}
        self.followers: dict[int, set[int]] = {}
        # Что друзьям уже сообщено: (на AsoPlay, что смотрит); и кто это — пока не сообщено «вышел»
        self.published: dict[int, tuple[bool, tuple | None]] = {}
        self.on_screen: set[int] = set()  # у человека есть вкладка на экране (или в паузе GRACE) — для колокольчика
        self.told: dict[int, tuple] = {}  # что сказано соцсети: видим ("online", смотрит) или скрыт ("hidden", None)
        self.briefs: dict[int, dict[str, Any]] = {}
        self._privacy: dict[int, tuple[float, privacy_rules.Privacy]] = {}
        self._titles: dict[int, tuple[str, str]] = {}
        self._status: dict[str, Any] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._check: asyncio.Task | None = None  # сверка сессий в пути — следующая не начинается поверх
        # Сверка сессий человека по client_session_ended в пути, и у кого за это время пришло ещё событие
        self._people: dict[int, asyncio.Task] = {}
        self._again: set[int] = set()
        self._fades: dict[int, asyncio.TimerHandle] = {}  # таймер «вышел» человека — на конец его паузы
        # Ссылки на фоновые задачи: без них asyncio может собрать задачу на полпути
        self._background: set[asyncio.Task] = set()
        # Соединение сервер–сервер с realtime соцсети
        self.social = as_realtime.SocialLink(self.social_snapshot, self.on_social_event)

    def spawn(self, coro) -> None:
        """Фоновая задача с сохранённой ссылкой, чтобы asyncio не собрал её на полпути."""
        task = asyncio.create_task(coro)
        self._background.add(task)
        task.add_done_callback(self._background.discard)
    # ----- отправка и закрытие -----
    async def send(self, conn: Conn, data: dict[str, Any]) -> None:
        """Отправить кадр вкладке; не принимает за SEND_TIMEOUT — закрыть, она переподключится."""
        try:
            await asyncio.wait_for(conn.ws.send_json(data), SEND_TIMEOUT)
        except Exception:  # noqa: BLE001 — вкладка не принимает: закрываем, она переподключится
            await self.close(conn, 1011)

    async def close(self, conn: Conn, code: int) -> None:
        """Закрыть соединение с кодом; 4001 (вход закрыт) — с причиной вкладки (Conn.ending), если она известна: без
        причины закрытие то же, что всегда. Ошибка закрытия не важна."""
        reason = conn.ending if code == 4001 else ""
        try:
            if reason:
                await conn.ws.close(code=code, reason=reason)
            else:
                await conn.ws.close(code=code)
        except Exception:  # noqa: BLE001
            pass

    async def drop_session(self, session: str, reason: str = "") -> None:
        """Вход закрыт (выход, бан, удаление аккаунта): вкладки этой сессии переподключаются гостями. Причина
        (account_deleted) ставится всем вкладкам до первого закрытия: закрой ту же вкладку кто-то ещё (сверка
        сессий) — она уйдёт с ней же."""
        doomed = [c for c in self.conns.values() if c.session and c.session == session]
        for conn in doomed:
            conn.ending = reason or conn.ending
        for conn in doomed:
            await self.close(conn, 4001)

    def drop_session_from_thread(self, session: str, reason: str = "") -> None:
        """drop_session из обычного обработчика (поток)."""
        if self._loop is not None:
            asyncio.run_coroutine_threadsafe(self.drop_session(session, reason), self._loop)

    async def account_changed(self, user_id: int, part: dict[str, Any]) -> None:
        """Человек сменил настройки или приватность: кадр «settings» с полными значениями во все его вкладки, и в ту,
        что сменила (у неё они те же). Пропустившая кадр вкладка сойдётся на следующем."""
        await self._to_people([user_id], {"type": "settings", **part})

    def account_changed_from_thread(self, user_id: int, part: dict[str, Any]) -> None:
        """account_changed из обычного обработчика (поток)."""
        if self._loop is not None:
            asyncio.run_coroutine_threadsafe(self.account_changed(user_id, part), self._loop)

    async def personal_changed(self, user_id: int, part: dict[str, Any]) -> None:
        """Своя оценка или озвучка тайтла сменились: кадр «personal» с одной частью во все вкладки человека, и в ту, что
        сменила. Только ему: друзьям и в присутствие — никогда."""
        await self._to_people([user_id], {"type": "personal", **part})

    def personal_changed_from_thread(self, user_id: int, part: dict[str, Any]) -> None:
        """personal_changed из обычного обработчика (поток)."""
        if self._loop is not None:
            asyncio.run_coroutine_threadsafe(self.personal_changed(user_id, part), self._loop)


hub = Hub()
friend_data.friend_listeners.append(hub.friends_from_thread)
presence_batch.batch_needed = lambda: not hub.social.connected
# Жалобы изменились (новая или без автора после стирания §18) — панели кадр соцсети admin_changed (§16)
video_reports.announce = lambda: hub.later_from_thread(0, hub.social.send, {"type": "admin_changed", "tab": "reports"})


async def startup(link: bool = True) -> None:
    """Запустить хаб (обработчик старта FastAPI); link=False — связь с соцсетью позже (core/lifecycle.py)."""
    await hub.start(link)


async def shutdown() -> None:
    """Остановить хаб."""
    await hub.stop()


def privacy_changed(user_id: int, lists_opened: bool = False) -> None:
    """Из обычного обработчика (поток): человек поменял настройки присутствия; lists_opened — снял скрытие списков."""
    hub.privacy_changed_from_thread(user_id, lists_opened)


def status_changed() -> None:
    """Из обычного обработчика (поток): в панели Anime Social поменяли то, что видят все вкладки."""
    hub.status_changed_from_thread()


def lists_changed(user_id: int, items: list[dict[str, Any]], activity: bool | None = None) -> None:
    """Из потока: записи списков человека сменились (правило 30 дней, досмотр, ручные смены) — его вкладки
    перекрашивают списки; activity — см. Hub.lists_changed."""
    hub.lists_changed_from_thread(user_id, items, activity)


def account_changed(user_id: int, part: dict[str, Any]) -> None:
    """Из обычного обработчика (поток): человек сменил настройки ({"settings": …}) или приватность ({"privacy": …}) —
    все его вкладки узнают сразу (кадр «settings», полные значения после записи)."""
    hub.account_changed_from_thread(user_id, part)


def personal_changed(user_id: int, part: dict[str, Any]) -> None:
    """Из обычного обработчика (поток): своя оценка или озвучка тайтла сменились — все вкладки человека узнают сразу
    (кадр «personal»; часть собирает core/functions/personal_live.py)."""
    hub.personal_changed_from_thread(user_id, part)


def drop_session(session: str, reason: str = "") -> None:
    """Из обычного обработчика (поток): вход закрыт — выход из AsoPlay или ответ соцсети (reason — см. Hub.close)."""
    hub.drop_session_from_thread(session, reason)
