"""
Обрыв апстрима посреди тела (core/modules/player/fetch.py, stream_body): исключение источника — одна строка в журнал
(хост, сколько байт отдано, тип), без адреса, и обрыв уходит зрителю, как прежде; уход зрителя (поток закрыт
посреди тела) в журнал не пишется.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/player_guard: вход (core/tests/test_player_guard.py) собирает части по порядку.
"""
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from core.modules.player import client as player_client
from core.modules.player import routes as player
from core.tests.player_guard.stubs import request

VIDEO = "https://ok6-14.vkuser.net/?expires=1&sig=SECRET&id=1"


class Body(httpx.AsyncByteStream):
    """Тело источника: куски, потом (error) обрыв со стороны источника."""

    def __init__(self, chunks, error=None):
        self.chunks, self.error = chunks, error

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk
        if self.error:
            raise self.error

    async def aclose(self):
        """Закрыть нечего."""


class StreamBreak(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        # Свежий журнал обрывов: прошлые проверки не глушат строку минутным пределом
        self.enterContext(patch.object(player_client, "_log_stream_break",
                                       player_client._RefusalLog("upstream broke mid-body for")))

    async def response(self, body):
        """Ответ прокси на видео, тело которого отдаёт body."""
        upstream = httpx.Response(206, headers={"content-type": "video/mp4", "content-length": "300"}, stream=body,
                                  request=httpx.Request("GET", VIDEO))
        self.enterContext(patch.object(player_client, "_send", AsyncMock(return_value=upstream)))
        return await player.proxy(request(), VIDEO, None)

    async def test_an_upstream_break_mid_body_is_one_line_with_host_bytes_and_type(self):
        response = await self.response(Body([b"a" * 100, b"b" * 50], httpx.ReadError("peer closed connection")))
        got = b""
        with self.assertLogs(player_client.log, "INFO") as logs, self.assertRaises(httpx.ReadError):
            async for chunk in response.body_iterator:
                got += chunk
        self.assertEqual(len(got), 150)
        self.assertEqual(logs.output, ["INFO:asoplay.player_proxy:player proxy upstream broke mid-body for "
                                       "ok6-14.vkuser.net (ReadError after 150 bytes)"])

    async def test_a_viewer_leaving_mid_body_is_not_logged(self):
        response = await self.response(Body([b"a" * 100, b"b" * 100]))
        iterator = response.body_iterator
        with self.assertNoLogs(player_client.log, "INFO"):
            await iterator.__anext__()
            await iterator.aclose()  # зритель ушёл: поток закрыт посреди тела


if __name__ == "__main__":
    unittest.main()
