"""
Связь хаба с realtime соцсети — переподключение (core/classes/as_realtime_connection.py): срок попытки, пауза после
обрыва и после чистого закрытия, адрес в своём потоке и с памятью, ERROR о простое не чаще раза в минуту. Сроки и
повторы подменяются в as_realtime_connection; паузы переподключения — признаком, а не часами: их asyncio.sleep
записывает просимую паузу и проходит сразу (З19.2). Сам realtime соцсети подменён; живую базу не трогают.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import concurrent.futures
import json
import time
import unittest
from unittest.mock import patch

import websockets

from core.classes import as_realtime, as_realtime_connection


class _RealtimeWS:
    """Поддельный realtime: отдаёт свои кадры, потом обрыв без закрывающего кадра (как 02.11 на проде) или живёт."""

    def __init__(self, frames, alive):
        self.frames, self.alive, self.sent = list(frames), alive, []

    async def send(self, data):
        self.sent.append(json.loads(data))

    def __aiter__(self):
        return self

    async def __anext__(self):
        await asyncio.sleep(0.01)
        if self.frames:
            return json.dumps(self.frames.pop(0))
        if self.alive:
            await asyncio.Event().wait()
        raise websockets.ConnectionClosedError(None, None)


class _Connect:
    """connect для SocialLink: сессии по очереди — (кадры, жива ли); время каждого подключения — в opened."""

    def __init__(self, *sessions):
        self.sessions, self.opened = list(sessions), []

    def __call__(self, url, **_):
        frames, alive = self.sessions.pop(0) if self.sessions else ([{"type": "ready"}], True)
        opened, ws = self.opened, _RealtimeWS(frames, alive)

        class Context:
            async def __aenter__(self):
                opened.append(time.monotonic())
                return ws

            async def __aexit__(self, *exc):
                return False
        return Context()


class _Pauses:
    """asyncio для as_realtime_connection: паузы цикла (sleep с задержкой) записываются в asked и проходят сразу,
    остальное — настоящий asyncio."""

    def __init__(self):
        self.asked = []

    def __getattr__(self, name):
        return getattr(asyncio, name)

    async def sleep(self, delay, *args):
        if delay:
            self.asked.append(delay)
        await asyncio.sleep(0)


class ReconnectTests(unittest.IsolatedAsyncioTestCase):
    """Переподключение после обрыва: срок попытки, пауза, адрес в своём потоке и с памятью."""

    async def asyncSetUp(self):
        self.config_calls = []
        self.config_delay = 0.0
        for p in (patch.object(as_realtime_connection.as_sessions, "enabled", return_value=True),
                  patch.object(as_realtime_connection.config, "as_client_keys", return_value=("c", "s")),
                  patch.object(as_realtime_connection.as_api, "call", side_effect=self.system_config),
                  patch.object(as_realtime_connection, "FIRST_RETRY", 0.05), patch.object(as_realtime_connection, "BACKOFF_MAX", 0.2),
                  patch.object(as_realtime_connection, "_tls", return_value=None)):  # поддельному realtime TLS не нужен
            p.start()
            self.addCleanup(p.stop)

    def system_config(self, method, path):
        self.config_calls.append(path)
        time.sleep(self.config_delay)
        return {"realtime": {"url": "wss://realtime.test/app"}}

    def link(self, connect):
        async def snapshot():
            return {"users": []}

        async def on_event(*_):
            return None
        link = as_realtime.SocialLink(snapshot, on_event, connect=connect)
        self.addAsyncCleanup(link.stop)
        return link

    async def until(self, cond, wait=30.0):  # предел — сторож провала (З19): на зелёном прогоне не ждёт
        deadline = time.monotonic() + wait
        while not cond() and time.monotonic() < deadline:
            await asyncio.sleep(0.01)
        return cond()

    async def test_an_abrupt_close_connects_again_at_once_and_reuses_the_address(self):
        connect = _Connect(([{"type": "ready"}], False), ([{"type": "ready"}], True))
        link, pauses = self.link(connect), _Pauses()
        with patch.object(as_realtime_connection, "asyncio", pauses), \
                patch.object(as_realtime_connection, "BACKOFF_MAX", 5):
            link.start()
            self.assertTrue(await self.until(lambda: len(connect.opened) == 2 and link.ready))
        self.assertEqual(pauses.asked, [1])  # первая ступень: min(BACKOFF_MAX, 1), не BACKOFF_MAX и не следующая
        self.assertEqual(self.config_calls, ["/system/config"])  # адрес запомнен: /system/config — один раз

    async def test_a_hanging_config_request_does_not_hold_the_attempt(self):
        self.config_delay = 0.6
        connect = _Connect()
        link = self.link(connect)
        with patch.object(as_realtime_connection, "ATTEMPT_TIMEOUT", 0.2), \
                self.assertLogs("asoplay.as_realtime", "WARNING") as logs:
            link.start()
            self.assertTrue(await self.until(lambda: any("no ready within" in m for m in logs.output)))
            self.config_delay = 0.0
            self.assertTrue(await self.until(lambda: link.ready))

    async def test_a_busy_shared_thread_pool_does_not_stop_reconnecting(self):
        loop = asyncio.get_running_loop()
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        self.addCleanup(pool.shutdown, wait=False)
        loop.set_default_executor(pool)
        busy = loop.run_in_executor(None, time.sleep, 1.5)  # общий пул занят чужой работой
        connect = _Connect()
        link = self.link(connect)
        link.start()
        self.assertTrue(await self.until(lambda: link.ready, wait=0.8))
        await busy

    async def test_the_address_is_read_again_after_several_failures(self):
        link = self.link(_Connect())
        self.assertEqual(await link._realtime_url(0), "wss://realtime.test/app")
        link.url = "wss://realtime.test/app"
        await link._realtime_url(as_realtime_connection.URL_STALE_AFTER - 1)
        self.assertEqual(len(self.config_calls), 1)
        await link._realtime_url(as_realtime_connection.URL_STALE_AFTER)
        self.assertEqual(len(self.config_calls), 2)

    async def test_a_link_down_for_a_minute_is_an_error_once_a_minute(self):
        link = self.link(_Connect())
        link._down_since = time.monotonic() - as_realtime_connection.DOWN_ERROR_AFTER - 1
        with self.assertLogs("asoplay.as_realtime", "ERROR") as logs:
            link._log_if_down()
            link._log_if_down()
        self.assertEqual(len(logs.output), 1)

    async def test_a_clean_close_connects_again_after_the_first_pause(self):
        connect = _Connect(([{"type": "ready"}, {"type": "error", "code": "restart"}], True), ([{"type": "ready"}], True))
        link, pauses = self.link(connect), _Pauses()
        # кадр error (перезапуск соцсети) — конец соединения без обрыва: failures = 0. BACKOFF_MAX больше порога, чтобы
        # пауза FIRST_RETRY отличалась и от неё: на проде это 1 с против 30 с без связи
        with patch.object(as_realtime_connection, "BACKOFF_MAX", 1.0), \
                patch.object(as_realtime_connection, "asyncio", pauses), \
                self.assertLogs("asoplay.as_realtime", "ERROR"):
            link.start()
            self.assertTrue(await self.until(lambda: len(connect.opened) == 2 and link.ready))
        # FIRST_RETRY (0.05), не ступень отступа и не BACKOFF_MAX
        self.assertEqual(pauses.asked, [as_realtime_connection.FIRST_RETRY])


if __name__ == "__main__":
    unittest.main()
