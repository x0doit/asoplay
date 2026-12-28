"""
Видео озвучки (/src/videos): адрес плеера идёт кадром, а корень сайта — заглушка источника, его видео — из get_videos.
В старой ветке «серия → все видео» озвучку на снятом хосте (Sibnet) не спрашивают вовсе. Ключ не озвучки и не серии —
400 до источника, без трассы в журнале.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

У sameband (anicli-api 0.8.6) url озвучки — «https://sameband.studio», корень сайта; кадром он давал в плеере
сырой отказ хоста. Правило общее: корень любого сайта (и «https://plapi.cdnvideohub.com») — не кадр, вместо него идут
потоки из get_videos. Источник и фильтр рекламы подменены: сеть не трогается.
"""
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import HTTPException

from core.api.sections.sources import media
from core.functions import source_filters
from core.functions import source_routing as routing, sources as source_registry

KODIK = "https://kodikplayer.com/serial/123/abc/720p"
STREAMS = [SimpleNamespace(url="https://sameband.studio/v/1/1080.m3u8", quality=1080, type="m3u8", headers=None),
           SimpleNamespace(url="https://sameband.studio/v/1/720.m3u8", quality=720, type="m3u8", headers=None)]


async def direct(source, op, run, timeout):
    """Вызов источника сразу прямым маршрутом, без счёта сбоев и моста."""
    return await run("direct")


class SourceVideos(unittest.IsolatedAsyncioTestCase):
    async def videos(self, url):
        """Видео озвучки с адресом url; get_videos отдаёт потоки STREAMS."""
        dub = SimpleNamespace(url=url, title="sameband.studio", get_videos=Mock(return_value=STREAMS))
        with patch.object(source_registry, "get", return_value=dub), \
             patch.object(routing, "source_call", AsyncMock(side_effect=direct)), \
             patch.object(source_filters.adblock, "filter_videos", AsyncMock(side_effect=lambda v: v)):
            return await media.videos("key", "sameband"), dub.get_videos

    async def test_site_root_is_a_stub_and_its_streams_are_returned(self):
        # Корень sameband и корень API CVH — не плееры; битый адрес — тоже, и без 500
        for url in ("https://sameband.studio", "https://sameband.studio/", "https://sameband.studio?x=1",
                    "https://plapi.cdnvideohub.com", "https://[bad/x"):
            with self.subTest(url=url):
                videos, get_videos = await self.videos(url)
                self.assertEqual([(v["url"], v["type"], v["quality"]) for v in videos],
                                 [(s.url, "m3u8", s.quality) for s in STREAMS])
                get_videos.assert_called_once()

    async def test_player_page_still_goes_as_a_frame(self):
        videos, get_videos = await self.videos(KODIK)
        self.assertEqual([(v["url"], v["type"]) for v in videos], [(KODIK, "iframe")])
        get_videos.assert_not_called()

    async def test_a_retired_host_is_not_asked_for_its_videos(self):
        # Ключ — серия: её озвучки перебираются, у каждой свои видео; у Sibnet их не спрашивают (на проде — 8 с отказа)
        sibnet = SimpleNamespace(url="https://video.sibnet.ru/shell.php?videoid=1", title="Sibnet",
                                 get_videos=Mock(return_value=STREAMS))
        band = SimpleNamespace(url="https://sameband.studio", title="sameband.studio",
                               get_videos=Mock(return_value=STREAMS))
        episode = SimpleNamespace(get_sources=Mock(return_value=[sibnet, band]))
        with patch.object(source_registry, "get", return_value=episode), \
             patch.object(routing, "source_call", AsyncMock(side_effect=direct)), \
             patch.object(source_filters.adblock, "filter_videos", AsyncMock(side_effect=lambda v: v)):
            videos = await media.videos("key", "sameband")
        sibnet.get_videos.assert_not_called()
        band.get_videos.assert_called_once()
        self.assertEqual(sorted(v["url"] for v in videos), sorted(s.url for s in STREAMS))

    async def test_a_key_of_another_kind_is_a_400_before_the_source(self):
        # Ключ родного источника (словарь) при source=anilibria: раньше AttributeError в источнике — 502 с трассой
        call = AsyncMock()
        with patch.object(source_registry, "get", return_value={"type": "episode", "source": "oldyummy"}), \
             patch.object(routing, "source_call", call), self.assertNoLogs("asoplay", "ERROR"), \
             self.assertRaises(HTTPException) as error:
            await media.videos("key", "anilibria")
        self.assertEqual((error.exception.status_code, error.exception.detail), (400, "wrong_source_key"))
        call.assert_not_called()


if __name__ == "__main__":
    unittest.main()
