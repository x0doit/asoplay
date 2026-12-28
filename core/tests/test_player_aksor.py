"""
Плеер Aksor через прокси: документ на /video/<id> нашего сайта, хост видео в списке прокси, манифест DASH с абсолютной
базой.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Плеер Aksor берёт номер видео из location.pathname (/video/<id>), видео — DASH на tut-video.net с относительными
адресами кусков. Сеть не трогается: клиент плеера — растяжка, ответы источника — подставной транспорт.
"""
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from fastapi.responses import Response
from starlette.requests import Request

from core.classes.adblock import engine as adblock
from core.config import config
from core.functions.player_hosts import proxy_url_refusal
from core.modules.player import aksor as player_aksor, client as player_client, dash, fetch as player_fetch
from core.modules.player import kodik as player_kodik
from core.modules.player import routes as player

VIDEO_ID = "77b1da519f42ce051a45bafafe71ea3a"
PAGE = f"https://player.aksor.tv/video/{VIDEO_ID}"
MPD_URL = "https://old.tut-video.net/static13/video/a10661/subtitles/01/1080.mpd"
PERIOD = '<Period id="0"><AdaptationSet><SegmentTemplate initialization="init-$RepresentationID$.m4s"/>'
MPD = f'<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">\n{PERIOD}</AdaptationSet></Period></MPD>'


def setUpModule():
    """Растяжка: клиент плеера без подмены — AssertionError, а не выход в сеть."""
    trip = patch.object(player_client, "_get_client",
                        AsyncMock(side_effect=AssertionError("клиент плеера без подмены")))
    trip.start()
    unittest.addModuleCleanup(trip.stop)


def request(path, query=b"", method="GET"):
    return Request({"type": "http", "method": method, "headers": [], "path": path, "raw_path": path.encode(),
                    "query_string": query})


class AksorPage(unittest.IsolatedAsyncioTestCase):
    async def test_frame_sends_the_aksor_page_to_its_own_path(self):
        result = await player.frame(request("/player/frame"), PAGE + "?t=1")
        self.assertEqual((result.status_code, result.headers["location"]), (307, f"/video/{VIDEO_ID}?t=1"))
        for url in (f"https://aksor.tv/video/{VIDEO_ID}", "https://player.aksor.tv/embed.html?id=1",
                    "https://player.aksor.tv/video/a/b", "https://player.aksor.tv/video/%3Cscript%3E"):
            with self.subTest(url=url):
                result = await player.frame(request("/player/frame"), url)
                self.assertTrue(result.headers["location"].startswith("/player/documents/https/"), url)

    async def test_one_segment_is_aksor_and_three_are_kodik(self):
        with patch.object(player_fetch, "_fetch", AsyncMock(return_value=Response("doc"))) as fetch:
            req = request(f"/video/{VIDEO_ID}", b"t=1")
            result = await player_kodik.kodik_video(req, VIDEO_ID)
            fetch.assert_awaited_once_with(req, f"{PAGE}?t=1", f"{PAGE}?t=1", frame=True)
            self.assertEqual(result.headers["cache-control"], "no-store")
            fetch.reset_mock()
            req = request("/video/91873/060cab65/720p")
            await player_kodik.kodik_video(req, "91873/060cab65/720p")
            url = "https://kodikplayer.com/video/91873/060cab65/720p"
            fetch.assert_awaited_once_with(req, url, url, frame=True)
            fetch.reset_mock()
            req = request(f"/video/{VIDEO_ID}", method="HEAD")
            await player_kodik.kodik_video(req, VIDEO_ID)
            fetch.assert_awaited_once_with(req, PAGE, PAGE, frame=True)
            fetch.reset_mock()
            req = request(f"/video/{VIDEO_ID}", method="POST")
            await player_kodik.kodik_video(req, VIDEO_ID)
            url = f"https://kodikplayer.com/video/{VIDEO_ID}"
            fetch.assert_awaited_once_with(req, url, url, frame=True)

    async def test_document_on_its_path_keeps_the_frame_sandbox(self):
        page = b'<head><script type="module" src="/assets/index-x.js"></script></head><body><div id="root"></div></body>'
        client = httpx.AsyncClient(transport=httpx.MockTransport(
            lambda req: httpx.Response(200, headers={"content-type": "text/html"}, content=page)))
        with patch.object(player_client, "_get_client", AsyncMock(return_value=client)), \
             patch.object(adblock, "should_block", return_value=(False, "")):
            result = await player_kodik.kodik_video(request(f"/video/{VIDEO_ID}"), VIDEO_ID)
        body = result.body.decode()
        self.assertIn("sandbox", result.headers["content-security-policy"])
        self.assertIn("data-asoplay-bridge", body)
        self.assertIn("/player/modules/https/player.aksor.tv/assets/index-x.js", body)

    def test_one_segment_mask_and_trailing_slash(self):
        self.assertTrue(player_aksor.is_aksor_video("a" * 64))
        self.assertFalse(player_aksor.is_aksor_video("a" * 65))
        self.assertTrue(player_aksor.is_aksor_video(VIDEO_ID + "/"))
        self.assertFalse(player_aksor.is_aksor_video(VIDEO_ID + "//"))
        self.assertEqual(player_aksor.aksor_video_path(PAGE + "/?t=1"), f"/video/{VIDEO_ID}/?t=1")
        self.assertIsNone(player_aksor.aksor_video_path("https://player.aksor.tv/video/" + "a" * 65))

    def test_video_host_is_proxied_and_lookalikes_are_not(self):
        self.assertIsNone(proxy_url_refusal(MPD_URL))
        self.assertEqual(proxy_url_refusal("https://tut-video.net.evil.test/x.mpd"), "host not allowed")
        self.assertEqual(proxy_url_refusal("https://nottut-video.net/x.mpd"), "host not allowed")


class MpdRewrite(unittest.TestCase):
    def test_base_is_inserted_before_the_first_period_with_ampersands_escaped(self):
        out = dash._rewrite_mpd(MPD, MPD_URL + "?a=1&b=2")
        self.assertEqual(out.replace(f"<BaseURL>{MPD_URL}?a=1&amp;b=2</BaseURL>", "", 1), MPD)
        self.assertIn(f"</BaseURL>{PERIOD}", out)

    def test_top_bases_relative_absolute_and_empty(self):
        relative = MPD.replace("\n<Period", "\n<BaseURL> video/ </BaseURL><Period")
        self.assertIn("<BaseURL>https://old.tut-video.net/static13/video/a10661/subtitles/01/video/</BaseURL><Period",
                      dash._rewrite_mpd(relative, MPD_URL))
        absolute = MPD.replace("\n<Period", "\n<BaseURL>https://cdn.example.test/v/?k=1&amp;x=2</BaseURL><Period")
        self.assertEqual(dash._rewrite_mpd(absolute, MPD_URL), absolute)
        empty = MPD.replace("\n<Period", "\n<BaseURL/><BaseURL>v/</BaseURL><Period")
        self.assertIn(f"<BaseURL>{MPD_URL}</BaseURL><BaseURL>https://old.tut-video.net/static13/video/a10661/subtitles/01/v/"
                      f"</BaseURL><Period", dash._rewrite_mpd(empty, MPD_URL))

    def test_lower_bases_comments_and_cdata_are_untouched(self):
        lower = MPD.replace("<AdaptationSet>", "<AdaptationSet><BaseURL>audio/</BaseURL>")
        out = dash._rewrite_mpd(lower, MPD_URL)
        self.assertIn("<AdaptationSet><BaseURL>audio/</BaseURL>", out)
        self.assertIn(f"<BaseURL>{MPD_URL}</BaseURL><Period", out)  # на уровне MPD своей нет — вставлена
        for hidden in ("<!-- <Period> <BaseURL>x/</BaseURL> -->", "<![CDATA[<Period> <BaseURL>x/</BaseURL>]]>"):
            with self.subTest(hidden=hidden):
                out = dash._rewrite_mpd(MPD.replace("\n<Period", f"\n{hidden}\n<Period"), MPD_URL)
                self.assertIn(f"{hidden}\n<BaseURL>{MPD_URL}</BaseURL><Period", out)

    def test_odd_manifests_are_left_as_they_are(self):
        for text in ('<MPD><!-- <Period id="0"> --></MPD>', MPD.replace("\n<Period", "\n<BaseURL>v/<Period"),
                     MPD.replace("\n<Period", "\n<BaseURL <Period")):
            with self.subTest(text=text[:60]):
                self.assertEqual(dash._rewrite_mpd(text, MPD_URL), text)

    def test_unclosed_tags_take_linear_time(self):
        # 750 КБ и предел 0,25 с. Замер 2026-11-30: разбор только вперёд тратит на такой вход ~0,7 мс (запас ~350×,
        # нагрузка столько не съест), а квадратичный — поиск закрывающей метки заново от каждой незакрытой — ~7–16 с
        for chunk in ("<!--", "<![CDATA[", "<BaseURL>", "<BaseURL "):
            for tail in ("", "<Period>"):
                text = "<MPD>" + chunk * (750_000 // len(chunk)) + tail
                with self.subTest(chunk=chunk, tail=tail):
                    started = time.perf_counter()
                    dash._rewrite_mpd(text, MPD_URL)
                    self.assertLess(time.perf_counter() - started, 0.25)

    def test_growth_is_capped_while_rewriting(self):
        # Путь манифеста ~4 КБ: и пустая BaseURL (весь адрес), и относительная (urljoin берёт путь, а не query) станут ~4 КБ
        long_base = "https://old.tut-video.net/" + "d/" * 2000 + "1080.mpd"
        few = MPD.replace("\n<Period", "\n" + "<BaseURL/>" * 3 + "<Period")
        with self.assertNoLogs("asoplay.player_proxy", "WARNING"):
            self.assertEqual(dash._rewrite_mpd(few, long_base).count("<BaseURL>"), 3)
        for tag in ("<BaseURL/>", "<BaseURL>a</BaseURL>"):
            many = MPD.replace("\n<Period", "\n" + tag * 50 + "<Period")
            with self.subTest(tag=tag), self.assertLogs("asoplay.player_proxy", "WARNING") as logs:
                self.assertEqual(dash._rewrite_mpd(many, long_base), many)
            self.limit_logged(logs, "old.tut-video.net", "1080.mpd", "d/d/")
        huge = "<MPD>" + "<BaseURL/>" * 300_000 + "<Period>"  # 3 МБ: рост оборвётся на первых тегах, не после сборки
        searched, regex = [], dash._BASE_OPEN
        counting = SimpleNamespace(search=lambda *args: searched.append(args[1:]) or regex.search(*args))
        started = time.perf_counter()
        with self.assertLogs("asoplay.player_proxy", "WARNING") as logs, patch.object(dash, "_BASE_OPEN", counting):
            self.assertIs(dash._rewrite_mpd(huge, long_base), huge)
        self.assertLess(time.perf_counter() - started, 1.0)
        # Обрыв — признак работы, а не ответа: полная BaseURL на 4043 знака длиннее пустой <BaseURL/>, и
        # 16 × 4043 = 64 688 < 65 536 < 17 × 4043 — предел перейдён на 17-м теге, дальше теги не ищутся
        self.assertEqual(len(searched), 17)
        self.limit_logged(logs, "old.tut-video.net", "1080.mpd", "d/d/")
        # Без своей BaseURL вставка сама длиннее предела (адрес манифеста больше 64 КБ) — тоже как есть и строка в журнал
        with self.assertLogs("asoplay.player_proxy", "WARNING") as logs:
            self.assertIs(dash._rewrite_mpd(MPD, "https://cdn.example.test/" + "a" * 70_000 + ".mpd"), MPD)
        self.limit_logged(logs, "cdn.example.test", "aaaa")

    def limit_logged(self, logs, host, *absent):
        """Одна строка журнала о пределе: хост есть, кусков адреса (пути, имени манифеста) нет."""
        self.assertEqual(len(logs.records), 1, logs.output)
        self.assertIn(f"host {host}", logs.output[0])
        for piece in absent:
            self.assertNotIn(piece, logs.output[0])

    def test_only_a_real_mpd_is_recognised(self):
        self.assertTrue(dash._is_dash("application/octet-stream", MPD_URL, MPD.encode()))
        self.assertTrue(dash._is_dash("application/dash+xml", "https://x.test/manifest", MPD.encode()))
        self.assertFalse(dash._is_dash("application/octet-stream", MPD_URL, b"\x00\x01binary"))
        self.assertFalse(dash._is_dash("application/xml", "https://x.test/feed.xml", MPD.encode()))


class MpdThroughProxy(unittest.IsolatedAsyncioTestCase):
    async def fetch(self, url, body, content_type="application/octet-stream"):
        client = httpx.AsyncClient(transport=httpx.MockTransport(
            lambda req: httpx.Response(200, headers={"content-type": content_type}, content=body)))
        with patch.object(player_client, "_get_client", AsyncMock(return_value=client)), \
             patch.object(adblock, "should_block", return_value=(False, "")):
            return await player_fetch._fetch(request("/player/proxy"), url, PAGE)

    async def test_manifest_gets_its_base_and_dash_type(self):
        result = await self.fetch(MPD_URL, MPD.encode())
        self.assertEqual(result.headers["content-type"], "application/dash+xml")
        self.assertEqual(sum(1 for k, _ in result.raw_headers if k.lower() == b"content-type"), 1)
        self.assertIn(f"<BaseURL>{MPD_URL}</BaseURL><Period".encode(), result.body)
        self.assertEqual(int(result.headers["content-length"]), len(result.body))

    async def test_not_a_manifest_keeps_its_bytes(self):
        blob = b"\xff\xfe\x00binary\x80"
        result = await self.fetch(MPD_URL, blob)
        self.assertEqual((result.body, result.headers["content-type"]), (blob, "application/octet-stream"))

    async def test_big_manifest_is_passed_as_is(self):
        with patch.object(config, "PLAYER_MAX_TEXT_REWRITE", 10):
            result = await self.fetch(MPD_URL, MPD.encode())
        self.assertEqual(result.body, MPD.encode())


if __name__ == "__main__":
    unittest.main()
