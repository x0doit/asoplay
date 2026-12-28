"""
Кадр библиотеки AsoPlayer (core/modules/player/frame_lib.py) — наш чистый кадр с видео; сборки на сервере нет —
кадр ошибки. Данные кадра — JSON-настройками в его <script>: источники (у HLS — тип hls, у потока напрямую —
запасной адрес через прокси), адреса страниц, hls.js, а срок ссылок и своя разметка кнопок — у потока напрямую.
Кадр библиотеки — по метке p=1 страницы, без неё — просьба обновить страницу, и странице кадр ничего не шлёт. Метка
наша: Kodik её не получает, разметка другой озвучки сверяет адрес кадра без неё.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import json
import re
import unittest
from unittest.mock import patch

from starlette.requests import Request

from core.modules.player import frame as player_frame, frame_lib, kodik_foreign
from core.modules.player.headers import _FRAME_SANDBOX

# Сборка кадра в проверке — своя: настоящая лежит вне git (design/EDDAS/player/vendor/asoplayer)
PAGE = ('<!DOCTYPE html><html><head><script type="application/json" id="asoplayer-config">{}</script></head>'
        '<body class="asoplayer"></body></html>')


def _settings(body: str) -> dict:
    """Настройки кадра библиотеки из его документа."""
    return json.loads(re.search(r'id="asoplayer-config">(.*?)</script>', body).group(1))


class LibraryFrame(unittest.TestCase):
    def frame(self, **kwargs):
        with patch.object(frame_lib, "_LIB_PAGE", PAGE):
            return player_frame._clean_video_frame("https://vk.example/master.m3u8", "https://vk.com/", **kwargs)

    def test_sources_origins_and_page_settings_under_the_sandbox(self):
        sources = [{"label": "720p", "url": "https://vk.example/720.m3u8"},
                   {"label": "480p", "url": "https://vk.example/480.m3u8"}]
        reply = self.frame(sources=sources, page_origins=["https://play.example", "</script>"])
        settings = _settings(reply.body.decode("utf-8"))
        self.assertEqual([item["label"] for item in settings["sources"]], ["720p", "480p"])
        self.assertTrue(all(item["type"] == "hls" and item["url"].startswith("/player/proxy?")
                            for item in settings["sources"]))
        self.assertEqual(settings["origins"], ["https://play.example", "</script>"])
        self.assertEqual((settings["fullscreen"], settings["contextmenu"]), ("host", "host"))
        self.assertNotIn("expiresIn", settings)
        self.assertNotIn("hostData", settings)
        self.assertEqual(reply.body.decode("utf-8").count("</script>"), 1)  # «</script>» адреса — экраном
        self.assertTrue(reply.headers["content-security-policy"].endswith("; " + _FRAME_SANDBOX))
        self.assertEqual(reply.headers["cache-control"], "no-store")
        self.assertEqual(_settings(self.frame().body.decode("utf-8"))["origins"], [])  # нет адресов — кадр глух

    def test_direct_stream_has_a_backup_its_expiry_and_its_marks(self):
        sources = [{"label": "720p", "url": "https://p1.cdn.example/s/720.mp4:hls:manifest.m3u8"}]
        marks = {"opening": [10, 100], "skips": [[200, 260]]}
        settings = _settings(self.frame(sources=sources, direct=True, expires_in=3600, marks=marks).body.decode())
        item = settings["sources"][0]
        self.assertEqual(item["url"], sources[0]["url"])
        self.assertTrue(item["backup"].startswith("/player/proxy?") and item["backup"].endswith("&from=direct"))
        self.assertEqual((settings["expiresIn"], settings["hostData"]), (3600, {"marks": marks}))


class BuildAndMark(unittest.TestCase):
    def test_without_the_build_the_frame_is_the_error_frame(self):
        with patch.object(frame_lib, "_LIB_PAGE", ""):
            self.assertFalse(frame_lib.available())
            body = player_frame._clean_video_frame("https://vk.example/master.m3u8", "https://vk.com/").body
        self.assertIn(b'"asoplay:frame-error"', body)
        self.assertIn(b"load_failed", body)

    def test_without_the_mark_the_frame_asks_to_reload_the_page(self):
        def frame(query: bytes):
            page = Request({"type": "http", "method": "GET", "headers": [], "path": "/player/frame",
                            "query_string": query})
            with patch.object(frame_lib, "_LIB_PAGE", PAGE):
                return player_frame._clean_video_frame("https://vk.example/master.m3u8", "https://vk.com/",
                                                       library=frame_lib.asked(page))
        old_tab = frame(b"url=x")
        self.assertIn("Обновите страницу".encode("utf-8"), old_tab.body)
        self.assertNotIn(b"<script", old_tab.body)  # ни frame-error, ни frame-ready: вкладка никуда не уйдёт
        self.assertEqual(old_tab.headers["cache-control"], "no-store")
        self.assertIn(b'id="asoplayer-config"', frame(b"url=x&p=1").body)

    def test_the_mark_goes_neither_to_kodik_nor_to_the_foreign_marks_check(self):
        self.assertEqual(frame_lib.without_mark("d=a.b&p=1&d_sign=x%2Fy&p=10"), "d=a.b&d_sign=x%2Fy&p=10")
        self.assertEqual(frame_lib.without_mark("p=1"), "")
        page = kodik_foreign._inner("https://play.example/seria/1/abc/720p?d=x&p=1&min_age=16")
        self.assertEqual(kodik_foreign._path_query(page), "/seria/1/abc/720p?d=x&min_age=16")


if __name__ == "__main__":
    unittest.main()
