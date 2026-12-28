"""
Обрыв апстрима посреди тела (core/modules/player/fetch.py): исключение источника — одна строка в журнал (хост,
сколько байт отдано, тип), без адреса. У потока (stream_body) обрыв уходит зрителю, как прежде, — исключением
UpstreamBodyBroke, его запись снимает фильтр uvicorn (test_player_breaks); у текста, который читается целиком
(плейлист), — 502 player_upstream_failed, источник закрыт. Уход зрителя (поток закрыт посреди тела) в журнал
не пишется.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/player_guard: вход (core/tests/test_player_guard.py) собирает части по порядку.
"""
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException

from core.modules.player import client as player_client
from core.modules.player import routes as player
from core.modules.player.breaks import UpstreamBodyBroke
from core.tests.player_guard.stubs import request

VIDEO = "https://ok6-14.vkuser.net/?expires=1&sig=SECRET&id=1"
PLAYLIST = "https://ok6-14.vkuser.net/video.m3u8?expires=1&sig=SECRET&id=1"


class Body(httpx.AsyncByteStream):
    """Тело источника: куски, потом (error) обрыв со стороны источника."""

    def __init__(self, chunks, error=None):
        self.chunks, self.error, self.closed = chunks, error, False

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk
        if self.error:
            raise self.error

    async def aclose(self):
        """Источник закрыт."""
        self.closed = True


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
        with self.assertLogs(player_client.log, "INFO") as logs, self.assertRaises(UpstreamBodyBroke) as caught:
            async for chunk in response.body_iterator:
                got += chunk
        self.assertEqual(len(got), 150)
        self.assertIsInstance(caught.exception.__cause__, httpx.ReadError)
        self.assertEqual(logs.output, ["INFO:asoplay.player_proxy:player proxy upstream broke mid-body for "
                                       "ok6-14.vkuser.net (ReadError after 150 bytes)"])

    async def test_a_break_while_a_playlist_is_read_whole_is_502_and_the_same_line_without_an_error(self):
        body = Body([b"#EXTM3U\n", b"#EXT-X-VERSION:3\n"], httpx.RemoteProtocolError("peer closed connection"))
        upstream = httpx.Response(200, headers={"content-type": "application/vnd.apple.mpegurl"}, stream=body,
                                  request=httpx.Request("GET", PLAYLIST))
        self.enterContext(patch.object(player_client, "_send", AsyncMock(return_value=upstream)))
        with self.assertLogs(level="INFO") as logs, self.assertRaises(HTTPException) as caught:
            await player.proxy(request(), PLAYLIST, None)
        self.assertEqual((caught.exception.status_code, caught.exception.detail), (502, "player_upstream_failed"))
        self.assertIsInstance(caught.exception.__cause__, httpx.RemoteProtocolError)
        # Одна строка на весь журнал (корень): ни ERROR, ни трассы; адреса с подписью в строке нет
        self.assertEqual(logs.output, ["INFO:asoplay.player_proxy:player proxy upstream broke mid-body for "
                                       "ok6-14.vkuser.net (RemoteProtocolError after 25 bytes)"])
        self.assertTrue(body.closed)

    async def test_a_viewer_leaving_mid_body_is_not_logged(self):
        response = await self.response(Body([b"a" * 100, b"b" * 100]))
        iterator = response.body_iterator
        with self.assertNoLogs(player_client.log, "INFO"):
            await iterator.__anext__()
            await iterator.aclose()  # зритель ушёл: поток закрыт посреди тела


if __name__ == "__main__":
    unittest.main()
