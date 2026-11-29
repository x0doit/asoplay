"""
Кадр ошибки плеера говорит странице, почему не играет (asoplay:frame-error с reason): видео нет (not_found), не
загрузилось (load_failed), плеер не поддерживается (unsupported) — у каждого места CVH, VK, Sibnet и входа кадра своя
причина; чужая кодировка в плейлисте CVH и любое исключение у ответа видео — «не загрузилось», а не 500.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

По reason страница идёт к следующей озвучке или источнику (js/player/fallback.js, H2b). Сеть не трогается: ответы
подставлены в player_client._send.
"""
import re
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from starlette.requests import Request

from core.functions import site_settings
from core.modules.player import client as player_client, cvh as player_cvh, frame as player_frame
from core.modules.player import hosts as player_hosts, routes as player_proxy
from core.tests.cvh_harness import BOGUS, trip_player_client

CVH = "https://ru.yummyani.me/iframeCVH.html?dubbing_code=AnilibriaTV&anime_id=4224&episode=1"
ITEMS = {"items": [{"episode": 1, "vkId": "77", "voiceStudio": "AniLibria"}]}
SOURCES = {"sources": {"mpegHighUrl": "https://vd1.okcdn.ru/v/720.mp4"}, "thumbUrl": ""}


def setUpModule():
    """Клиент плеера без подмены — AssertionError, а не выход в сеть."""
    trip_player_client()


def page():
    """Запрос страницы за кадром."""
    return Request({"type": "http", "method": "GET", "headers": [], "path": "/player/frame", "query_string": b""})


def answer(status=200, json=None, raw=None, headers=None, error=None):
    """Ответ подставного хоста: JSON, сырые байты с заголовками или исключение вместо ответа."""
    return {"status": status, "json": json, "raw": raw, "headers": headers, "error": error}


def reason_of(response):
    """Причина из скрипта кадра ошибки; нет скрипта — None."""
    found = re.search(r'asoplay:frame-error",reason:"(\w+)"', response.body.decode("utf-8"))
    return found.group(1) if found else None


class Frames(unittest.IsolatedAsyncioTestCase):
    async def cvh(self, playlist, video=None, url=CVH):
        """Кадр CVH: ответ плейлиста playlist, ответ видео video."""
        async def send(method, target, **kwargs):
            spec = playlist if "/sv/playlist" in target else video
            if spec["error"] is not None:
                raise spec["error"]
            request = httpx.Request(method, target)
            if spec["raw"] is not None or spec["status"] == 204:
                return httpx.Response(spec["status"], content=spec["raw"] or b"", headers=spec["headers"],
                                      request=request)
            return httpx.Response(spec["status"], json=spec["json"], request=request)

        with patch.object(player_client, "_send", AsyncMock(side_effect=send)):
            return await player_cvh._cvh_frame(page(), url)

    async def test_every_cvh_place_says_why(self):
        cases = {
            "no anime_id": (await self.cvh(answer(json=ITEMS), url=CVH.replace("anime_id=4224&", "")), "not_found"),
            "204": (await self.cvh(answer(status=204)), "not_found"),
            "no vkId": (await self.cvh(answer(json={"items": []})), "not_found"),
            "playlist 500": (await self.cvh(answer(status=500, json={})), "load_failed"),
            "playlist charset=bogus": (await self.cvh(answer(raw=b'{"items": []}', headers=BOGUS)), "load_failed"),
            "video 403": (await self.cvh(answer(json=ITEMS), answer(status=403, json={})), "load_failed"),
            "video any exception": (await self.cvh(answer(json=ITEMS), answer(error=RuntimeError("boom"))),
                                    "load_failed"),
            "video without sources": (await self.cvh(answer(json=ITEMS), answer(json={"sources": {}})), "not_found"),
        }
        for name, (response, reason) in cases.items():
            with self.subTest(name):
                self.assertEqual(response.status_code, 200)
                self.assertEqual(reason_of(response), reason)
        self.assertIsNone(reason_of(await self.cvh(answer(json=ITEMS), answer(json=SOURCES))))  # играет — не ошибка

    async def test_vk_and_sibnet_say_why(self):
        async def down(method, target, **kwargs):
            raise httpx.ConnectError("down", request=httpx.Request(method, target))

        async def no_stream(method, target, **kwargs):
            return httpx.Response(200, text="<html>no stream</html>", request=httpx.Request(method, target))

        with patch.object(player_client, "_send", AsyncMock(side_effect=down)):
            vk_down = await player_hosts._vk_frame(page(), {"oid": "-1", "id": "2", "hash": ""})
            sibnet_down = await player_hosts._sibnet_frame(page(), "https://video.sibnet.ru/shell.php?videoid=1")
        with patch.object(player_client, "_send", AsyncMock(side_effect=no_stream)):
            vk_gone = await player_hosts._vk_frame(page(), {"oid": "-1", "id": "2", "hash": ""})
        self.assertEqual([reason_of(vk_down), reason_of(sibnet_down), reason_of(vk_gone)],
                         ["load_failed", "load_failed", "not_found"])
        self.assertIn("Видео недоступно", vk_gone.body.decode("utf-8"))

    async def test_a_refused_host_is_unsupported_with_403(self):
        with patch.object(site_settings, "player_off", return_value=False):
            response = await player_proxy.frame(page(), "https://example.com/player/1")
        self.assertEqual((response.status_code, reason_of(response)), (403, "unsupported"))


class ErrorPage(unittest.TestCase):
    def test_the_message_is_escaped_and_the_reason_comes_from_a_closed_list(self):
        response = player_frame._cvh_error_frame('Видео <b>"нет"</b>', "not_found")
        body = response.body.decode("utf-8")
        self.assertIn("Видео &lt;b&gt;&quot;нет&quot;&lt;/b&gt;", body)
        self.assertEqual(reason_of(response), "not_found")
        self.assertEqual(response.headers["cache-control"], "no-store")
        for reason in ("", "gone", 'x"});alert(1);//'):
            with self.subTest(reason=reason), self.assertRaises(ValueError):
                player_frame._cvh_error_frame("Видео не найдено", reason)


if __name__ == "__main__":
    unittest.main()
