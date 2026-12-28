"""
Повтор соединения клиента плеера (core/modules/player/client.py, _send_once): ConnectTimeout или ConnectError —
запрос не ушёл, новая попытка, всего четыре; не соединилось четырежды — 502 без пятой; ReadTimeout и отказ списка
не повторяются. В журнале — хост, этап и попытка, без адреса с запросом.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/player_guard: вход (core/tests/test_player_guard.py) собирает части по порядку.
"""
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException

from core.classes import http_public
from core.modules.player import client as player_client
from core.modules.player import routes as player
from core.tests.player_guard.stubs import KODIK, request


class Script:
    """Клиент плеера по сценарию: каждый send — следующий исход, исключение или код ответа."""

    timeout = httpx.Timeout(30.0)  # срок клиента по умолчанию, соединение в нём не ограничено

    def __init__(self, *outcomes):
        self.outcomes, self.sent = list(outcomes), 0

    def build_request(self, method, url, timeout, **kwargs):
        """Запрос как у httpx: срок — в расширении timeout."""
        return httpx.Request(method, url, extensions={"timeout": timeout.as_dict()}, **kwargs)

    async def send(self, req, stream=False, follow_redirects=False):
        """Следующий исход сценария."""
        self.sent += 1
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return httpx.Response(outcome, request=req, content=b"ok")


class ConnectRetry(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.object(player_client.asyncio, "sleep", AsyncMock()))
        # Свежие журналы повторов: прошлые проверки не глушат строку минутным пределом
        for name, what in (("_log_connect_retry", "connect retry for"),
                           ("_log_connect_retry_failed", "connect retry failed for")):
            self.enterContext(patch.object(player_client, name, player_client._RefusalLog(what)))

    def client(self, *outcomes):
        """Клиент плеера по сценарию вместо настоящего."""
        script = Script(*outcomes)
        self.enterContext(patch.object(player_client, "_get_client", AsyncMock(return_value=script)))
        return script

    async def test_connect_timeouts_are_retried_and_the_answer_comes_back(self):
        script = self.client(*(httpx.ConnectTimeout("tls: kodikplayer.com timed out") for _ in range(3)), 200)
        with self.assertLogs(player_client.log, "INFO") as logs:
            response = await player_client._send("GET", KODIK)
        self.assertEqual((response.status_code, script.sent), (200, 4))
        # Хосту — одна строка в минуту: попытки 3 и 4 уходят в счёт его следующей строки
        self.assertEqual(logs.output, ["INFO:asoplay.player_proxy:player proxy connect retry for kodikplayer.com"
                                       " (ConnectTimeout at tls, attempt 2)"])

    async def test_four_failed_connections_are_a_502_without_a_fifth_attempt(self):
        script = self.client(httpx.ConnectTimeout("name: kodikplayer.com timed out"),
                             httpx.ConnectError("tcp: refused"), httpx.ConnectTimeout("tls: kodikplayer.com timed out"),
                             httpx.ConnectError("down"), 200)
        with self.assertLogs(player_client.log, "INFO") as logs, self.assertRaises(HTTPException) as error:
            await player.proxy(request(), KODIK + "?token=SECRET", None)
        self.assertEqual((error.exception.status_code, script.sent), (502, 4))
        self.assertIn("INFO:asoplay.player_proxy:player proxy connect retry failed for kodikplayer.com"
                      " (ConnectError at ?)", logs.output)
        self.assertFalse([line for line in logs.output if "SECRET" in line or "/serial/" in line])  # без адреса

    async def test_read_timeout_and_a_refusal_are_not_retried(self):
        for exc in (httpx.ReadTimeout("slow"), httpx.PoolTimeout("busy"), http_public.Refused("not public")):
            script = self.client(exc, 200)
            with self.assertRaises(type(exc)):
                await player_client._send("GET", KODIK)
            self.assertEqual(script.sent, 1, type(exc).__name__)


if __name__ == "__main__":
    unittest.main()
