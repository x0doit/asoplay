"""
Пределы переписи прокси плеера: рост плейлиста m3u8 ограничен и считается по ходу переписи.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import patch

from core.modules.player import rewrite_assets

PLAYLIST_URL = "https://cloud.example.test/useruploads/0f1e2d3c/0123456789abcdef:2026112912/720.mp4:hls:manifest.m3u8"
PAGE = "https://player.example.test/seria/1234567/0123456789abcdef/720p?translations=false"
# Адрес плейлиста ~400 Б: каждая крошечная строка «a» станет адресом через прокси в ~1,6 КБ
LONG_URL = "https://cdn.example.test/" + "d/" * 190 + "index.m3u8"


def playlist(segments: int) -> str:
    """Обычный плейлист VOD: segments сегментов с короткими относительными именами."""
    lines = ["#EXTM3U", "#EXT-X-TARGETDURATION:6"]
    for i in range(1, segments + 1):
        lines += ["#EXTINF:2.000,", f"./720.mp4:hls:seg-{i}-v1-a1.ts"]
    return "\n".join(lines + ["#EXT-X-ENDLIST"]) + "\n"


class M3u8Growth(unittest.TestCase):
    def test_a_three_hour_playlist_is_still_rewritten(self):
        text = playlist(5400)  # 3 часа по 2 с: рост ~1,6 МБ — в пределе, и строки в журнал нет
        with self.assertNoLogs("asoplay.player_proxy", "WARNING"):
            rendered = rewrite_assets._rewrite_m3u8(text, PLAYLIST_URL, PAGE)
        self.assertEqual(rendered.count("/player/proxy?"), 5400)
        self.assertLess(len(rendered) - len(text), rewrite_assets._M3U8_GROWTH_LIMIT)

    def test_tiny_lines_under_a_long_address_are_passed_as_is(self):
        # Без предела — ~160 МБ ответа из 200–300 КБ: и записи, и URI="…" в строках-тегах
        for line in ("a", '#EXT-X-KEY:METHOD=AES-128,URI="a"'):
            text = "#EXTM3U\n" + (line + "\n") * 100_000
            with self.subTest(line=line), self.assertLogs("asoplay.player_proxy", "WARNING") as logs:
                self.assertIs(rewrite_assets._rewrite_m3u8(text, LONG_URL, LONG_URL), text)
            # Одна строка журнала: хост и предел есть, адреса нет (в нём бывают токены)
            self.assertEqual(len(logs.records), 1, logs.output)
            self.assertIn("host cdn.example.test", logs.output[0])
            self.assertIn(str(rewrite_assets._M3U8_GROWTH_LIMIT), logs.output[0])
            self.assertNotIn("index.m3u8", logs.output[0])
            self.assertNotIn("d/d/", logs.output[0])

    def test_growth_is_counted_while_rewriting(self):
        # Предел меньше — обрыв на первых строках, а не после переписи всех 20 000
        calls = []

        def counted(url, base=None):
            """Настоящий адрес через прокси, с подсчётом вызовов."""
            calls.append(url)
            return proxy_url(url, base)

        proxy_url = rewrite_assets._proxy_url
        with patch.object(rewrite_assets, "_M3U8_GROWTH_LIMIT", 64 * 1024), patch.object(rewrite_assets, "_proxy_url", counted), \
             self.assertLogs("asoplay.player_proxy", "WARNING"):
            text = "#EXTM3U\n" + "a\n" * 20_000
            self.assertIs(rewrite_assets._rewrite_m3u8(text, LONG_URL, LONG_URL), text)
        self.assertLess(len(calls), 100)

    def test_ad_lines_and_tags_still_work_under_the_limit(self):
        text = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:2,preroll advert\nad.ts\n#EXTINF:2,\nseg-1.ts\n"
        rendered = rewrite_assets._rewrite_m3u8(text, PLAYLIST_URL, PAGE)
        self.assertNotIn("ad.ts", rendered)
        self.assertEqual(rendered.count("/player/proxy?"), 2)  # ключ и сегмент
        self.assertTrue(rendered.endswith("\n"))


if __name__ == "__main__":
    unittest.main()
