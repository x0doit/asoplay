"""
Кадр CVH: плейлист и адреса видео запрашиваются от нашей страницы тайтла (api_headers: Origin — SITE_URL из
настроек, Referer — страница тайтла); сбой сети или статус ошибки у API — кадр «Видео не загрузилось» и строка INFO
без трассы, не чаще раза в минуту на хост; ответ, который не разобрать, — ERROR с трассой, как прежде.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

С 28.11.2026 API видео CVH отказывает (403 forbidden) запросу с Origin самого плеера, player.cdnvideohub.com: кадр
CVH на сайте показывал «Видео не загрузилось». Сеть не трогается: ответы API подставлены в player_client._send.
"""
import asyncio
import json
import time
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from starlette.requests import Request

from core.config import config
from core.modules.player import client as player_client, cvh as player_cvh

IFRAME = "https://ru.yummyani.me/iframeCVH.html?anime_id=52991&episode=1"
PLAYLIST = {"items": [{"episode": 1, "vkId": "777", "voiceStudio": "AniLibria"}]}
VIDEO = {"sources": {"mpegHighUrl": "https://vd1.okcdn.ru/v/720.mp4", "mpegLowUrl": "https://vd1.okcdn.ru/v/360.mp4"},
         "thumbUrl": "https://i.okcdn.ru/t.jpg"}
API = "plapi.cdnvideohub.com"
FAILED = "Видео не загрузилось"


def setUpModule():
    """Растяжка: клиент плеера без подмены — AssertionError, а не выход в сеть."""
    trip = patch.object(player_client, "_get_client",
                        AsyncMock(side_effect=AssertionError("клиент плеера без подмены")))
    trip.start()
    unittest.addModuleCleanup(trip.stop)


class CvhFrame(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        # Свежие пределы строк: прошлые проверки не глушат строку минутным пределом; окно — секунда, а не минута
        self.limits = {}
        for name, what in (("_log_playlist_failure", "cvh playlist failed for"),
                           ("_log_video_failure", "cvh video source failed for")):
            self.limits[name] = player_client._RefusalLog(what)
            self.limits[name].WINDOW = 1.0
            self.enterContext(patch.object(player_cvh, name, self.limits[name]))

    def request(self):
        return Request({"type": "http", "method": "GET", "headers": [], "path": "/player/frame",
                        "query_string": b"p=1"})  # метка страницы: без неё кадр с просьбой обновить страницу

    async def frame(self, video_status=200, playlist=None, video=None):
        """Кадр CVH на подставных ответах API; вызовы _send — списком (адрес, заголовки). playlist и video — исключение
        (или ответ) вместо обычного ответа этого запроса."""
        calls = []

        async def send(method, url, **kwargs):
            calls.append((url, kwargs.get("headers") or {}))
            answer = playlist if "/sv/playlist" in url else video
            if isinstance(answer, BaseException):
                raise answer
            if answer is not None:
                return answer
            if "/sv/playlist" in url:
                return httpx.Response(200, json=PLAYLIST, request=httpx.Request(method, url))
            return httpx.Response(video_status, json=VIDEO if video_status == 200 else {"error": "forbidden"},
                                  request=httpx.Request(method, url))

        with patch.object(player_client, "_send", AsyncMock(side_effect=send)):
            result = await player_cvh._cvh_frame(self.request(), IFRAME)
        return result, calls

    async def logged(self, **kwargs):
        """Кадр (frame) и записи журнала прокси плеера (asoplay.player_proxy) за него, любого уровня от INFO."""
        with self.assertLogs("asoplay.player_proxy", level="INFO") as logs:
            result, _ = await self.frame(**kwargs)
        return result.body.decode("utf-8"), logs

    async def test_playlist_and_video_are_asked_for_our_title_page(self):
        result, calls = await self.frame()
        self.assertEqual(result.status_code, 200)
        self.assertIn("vd1.okcdn.ru", result.body.decode("utf-8"))
        self.assertEqual([url.split("?")[0].rsplit("/", 2)[-2] for url, _ in calls], ["sv", "video"])
        for url, headers in calls:
            with self.subTest(url=url):
                self.assertEqual(headers, player_cvh.api_headers("52991"))

    def test_the_headers_are_our_site_and_its_title_page(self):
        self.assertEqual(player_cvh.api_headers("52991")["Origin"], config.SITE_URL)
        with patch.object(player_cvh, "SITE_URL", "https://site.test"):
            self.assertEqual(player_cvh.api_headers("52991"), {"Origin": "https://site.test",
                                                             "Referer": "https://site.test/anime/52991",
                                                             "Accept": "application/json"})

    async def test_refused_video_addresses_give_the_error_frame_and_one_line_without_a_trace(self):
        body, logs = await self.logged(video_status=403)
        self.assertIn(FAILED, body)
        self.assertNotIn(json.dumps(VIDEO["sources"]["mpegHighUrl"])[1:-1], body)
        self.assertEqual(logs.output, ["INFO:asoplay.player_proxy:player proxy cvh video source failed for "
                                       f"{API} (HTTPStatusError, HTTP 403)"])

    async def test_a_403_storm_is_one_line_and_a_count_on_the_next_line_never_an_error(self):
        with self.assertLogs("asoplay.player_proxy", level="INFO") as logs:
            for _ in range(5):
                result, _ = await self.frame(video_status=403)
                self.assertIn(FAILED, result.body.decode("utf-8"))
            limit = self.limits["_log_video_failure"]
            while time.monotonic() - limit._hosts[API][0] < limit.WINDOW:  # знак: окно хоста прошло
                await asyncio.sleep(0.02)
            await self.frame(video_status=403)
        self.assertEqual(logs.output, [
            f"INFO:asoplay.player_proxy:player proxy cvh video source failed for {API} (HTTPStatusError, HTTP 403)",
            f"INFO:asoplay.player_proxy:player proxy cvh video source failed for {API} (HTTPStatusError, HTTP 403)"
            "; 4 more for this host since its last line"])

    async def test_a_network_failure_of_the_playlist_is_the_error_frame_and_one_line(self):
        for error in (OSError("network is unreachable"), httpx.ConnectTimeout("timed out")):
            with self.subTest(error=type(error).__name__):
                self.limits["_log_playlist_failure"]._hosts.clear()
                body, logs = await self.logged(playlist=error)
                self.assertIn(FAILED, body)
                self.assertEqual(logs.output, ["INFO:asoplay.player_proxy:player proxy cvh playlist failed for "
                                               f"{API} ({type(error).__name__})"])

    async def test_an_answer_that_cannot_be_parsed_stays_an_error_with_a_trace(self):
        broken = httpx.Response(200, content=b"<html>", headers={"content-type": "application/json"},
                                request=httpx.Request("GET", f"https://{API}/api/v1/player/sv/playlist"))
        body, logs = await self.logged(playlist=broken)
        self.assertIn(FAILED, body)
        self.assertEqual([(r.levelname, r.getMessage()) for r in logs.records], [("ERROR", "cvh playlist failed")])
        self.assertIsInstance(logs.records[0].exc_info[1], ValueError)


if __name__ == "__main__":
    unittest.main()
