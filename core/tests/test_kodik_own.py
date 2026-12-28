"""
Kodik в нашем кадре (core/modules/player/kodik_own.py): зеркало Kodik при включённом своём плеере и ссылках от части
кода вне репозитория отдаёт чистый кадр — видео напрямую с CDN, запасной адрес через прокси с пометкой, CDN в CSP,
срок ссылок и разметка кнопок — кадру; выключено, ссылок нет или они не пришли за WAIT — кадр Kodik, как раньше.
Строка перехода на прокси — только у хоста Kodik. Сеть и часть подменены.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import re
import time
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from starlette.requests import Request

from core.functions import site_settings
from core.modules.player import client as player_client, fetch as player_fetch, frame_lib
from core.modules.player import kodik, kodik_closed, kodik_own

DOC = "https://kodikplayer.com/seria/1/abc/720p?only_episode=true"
CDN = "https://p12.solodcdn.com/s/m/abc/{}.mp4:hls:manifest.m3u8"
HTML = '<script>parseSkipButton("0:42-2:14,22:22-24:10", "anime")</script>'
# Сборка кадра библиотеки — своя: настоящая лежит вне git (design/EDDAS/player/vendor/asoplayer)
LIB_PAGE = '<html><script type="application/json" id="asoplayer-config">{}</script></html>'


def _request() -> Request:
    """GET документа зеркала /seria/… с query и меткой p=1, как его просит страница тайтла."""
    return Request({"type": "http", "method": "GET", "path": "/seria/1/abc/720p",
                    "query_string": b"only_episode=true&p=1",
                    "headers": [(b"host", b"play.example")], "scheme": "https", "server": ("play.example", 443)})


class KodikOwn(unittest.TestCase):
    def mirror(self, *, on: bool, found, stream=None):
        """Ответ зеркала и подменённый кадр Kodik (_fetch): свой плеер on, ответ части found (или её вызов stream)."""
        old = AsyncMock(return_value="kodik frame")
        document = httpx.Response(200, text=HTML, request=httpx.Request("GET", DOC))
        with patch.dict(site_settings.state.settings.features, {"kodik_own": on}), \
                patch.object(site_settings, "player_off", return_value=False), \
                patch.object(kodik_closed, "ready", return_value=True), \
                patch.object(kodik_closed, "stream", stream or AsyncMock(return_value=found)), \
                patch.object(player_client, "_send", AsyncMock(return_value=document)), \
                patch.object(player_fetch, "_fetch", old), \
                patch.object(frame_lib, "_LIB_PAGE", LIB_PAGE):
            return asyncio.run(kodik._kodik_mirror(_request(), "seria", "1/abc/720p")), old

    def test_own_frame_goes_direct_with_proxy_fallback_and_falls_back_to_kodik_without_links(self):
        found = {"qualities": {480: CDN.format(480), 720: CDN.format(720)}, "expires_at": int(time.time()) + 7200}
        response, old = self.mirror(on=True, found=found)
        old.assert_not_called()
        body, csp = response.body.decode("utf-8"), response.headers["content-security-policy"]
        settings = json.loads(re.search(r'id="asoplayer-config">(.*?)</script>', body).group(1))
        sources = settings["sources"]
        self.assertEqual([item["label"] for item in sources], ["720p", "480p"])
        self.assertEqual(sources[0]["url"], CDN.format(720))
        self.assertRegex(sources[0]["backup"], r"^/player/proxy\?.*&from=direct$")
        self.assertIn("media-src 'self' data: blob: https://*.solodcdn.com;", csp)
        self.assertIn("connect-src 'self' https://*.solodcdn.com;", csp)
        self.assertTrue(7100 <= settings["expiresIn"] <= 7200)
        self.assertEqual(settings["hostData"]["marks"],
                         {"own": True, "opening": [42, 134], "ending": [1342, 1450], "skips": []})
        # Выключено в панели или ссылок нет — кадр Kodik, как раньше
        for on, links in ((False, found), (True, None)):
            response, old = self.mirror(on=on, found=links)
            self.assertEqual(response, "kodik frame")
            old.assert_awaited_once()

    def test_late_links_give_kodik_frame_without_waiting_for_the_part(self):
        """Ссылки не пришли за WAIT — кадр Kodik сразу: свой срок части (20 с) кадр не ждёт."""
        async def late(*_args):
            await asyncio.sleep(5)
        started = time.monotonic()
        with patch.object(kodik_own, "WAIT", 0.05):
            response, old = self.mirror(on=True, found=None, stream=late)
        self.assertEqual((response, time.monotonic() - started < 2), ("kodik frame", True))
        old.assert_awaited_once()

    def test_fallback_line_only_for_kodik_hosts(self):
        """Строка перехода на прокси — только с пометкой from=direct и только у хоста вида kodik, без ссылки; второй
        запрос того же хоста в ту же минуту строки не пишет (client._log_direct_fallback)."""
        def ask(query: bytes) -> Request:
            return Request({"type": "http", "method": "GET", "path": "/player/proxy", "query_string": query,
                            "headers": []})
        with self.assertLogs("asoplay.player_proxy", "INFO") as logs:
            kodik_own.fallback_seen(ask(b"from=direct"), CDN.format(720))
            kodik_own.fallback_seen(ask(b"from=direct"), CDN.format(720))  # свой плеер браузера просит источник дважды
            kodik_own.fallback_seen(ask(b"from=direct"), "https://example.com/a.m3u8")
            kodik_own.fallback_seen(ask(b""), CDN.format(480))
        self.assertEqual(logs.output, ["INFO:asoplay.player_proxy:player proxy direct fallback p12.solodcdn.com "
                                       "(from=direct)"])


if __name__ == "__main__":
    unittest.main()
