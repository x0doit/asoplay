"""
Кадр CVH: плейлист и адреса видео запрашиваются от имени страницы, где плеер встроен (кадр Yummy).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

С 28.11.2026 API видео CVH отказывает (403 forbidden) запросу с Origin самого плеера, player.cdnvideohub.com: кадр
CVH на сайте показывал «Видео не загрузилось». Сеть не трогается: ответы API подставлены в player_client._send.
"""
import json
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from starlette.requests import Request

from core.modules.player import client as player_client, cvh as player_cvh

IFRAME = "https://ru.yummyani.me/iframeCVH.html?anime_id=52991&episode=1"
PLAYLIST = {"items": [{"episode": 1, "vkId": "777", "voiceStudio": "AniLibria"}]}
VIDEO = {"sources": {"mpegHighUrl": "https://vd1.okcdn.ru/v/720.mp4", "mpegLowUrl": "https://vd1.okcdn.ru/v/360.mp4"},
         "thumbUrl": "https://i.okcdn.ru/t.jpg"}


def setUpModule():
    """Растяжка: клиент плеера без подмены — AssertionError, а не выход в сеть."""
    trip = patch.object(player_client, "_get_client",
                        AsyncMock(side_effect=AssertionError("клиент плеера без подмены")))
    trip.start()
    unittest.addModuleCleanup(trip.stop)


class CvhFrame(unittest.IsolatedAsyncioTestCase):
    def request(self):
        return Request({"type": "http", "method": "GET", "headers": [], "path": "/player/frame", "query_string": b""})

    async def frame(self, video_status=200):
        """Кадр CVH на подставных ответах API; вызовы _send — списком (адрес, заголовки)."""
        calls = []

        async def send(method, url, **kwargs):
            calls.append((url, kwargs.get("headers") or {}))
            if "/sv/playlist" in url:
                return httpx.Response(200, json=PLAYLIST, request=httpx.Request(method, url))
            return httpx.Response(video_status, json=VIDEO if video_status == 200 else {"error": "forbidden"},
                                  request=httpx.Request(method, url))

        with patch.object(player_client, "_send", AsyncMock(side_effect=send)):
            result = await player_cvh._cvh_frame(self.request(), IFRAME)
        return result, calls

    async def test_video_addresses_are_asked_for_the_embedding_page(self):
        result, calls = await self.frame()
        self.assertEqual(result.status_code, 200)
        self.assertIn("vd1.okcdn.ru", result.body.decode("utf-8"))
        self.assertEqual([url.split("?")[0].rsplit("/", 2)[-2] for url, _ in calls], ["sv", "video"])
        for url, headers in calls:
            with self.subTest(url=url):
                self.assertEqual(headers["Origin"], "https://ru.yummyani.me")
                self.assertEqual(headers["Referer"], IFRAME)

    async def test_refused_video_addresses_give_the_error_frame(self):
        result, _ = await self.frame(video_status=403)
        self.assertEqual(result.status_code, 200)
        self.assertIn("Видео не загрузилось", result.body.decode("utf-8"))
        self.assertNotIn(json.dumps(VIDEO["sources"]["mpegHighUrl"])[1:-1], result.body.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
