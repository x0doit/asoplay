"""
Выключенные виды плееров (site_settings.players_off): вид по адресу, их озвучек нет в выборе, их кадры — кадр ошибки
player_off (403), запросы прокси — 403; пустой список включает всё обратно, VK живёт по своим правилам. Выключенное
автоматом самопроверки — так же, но только в act и без среза медиа. Снятый хост (Sibnet) — не вид: его страниц плеера
и видео нет в выборе при любом списке, его кадр — 403. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import re
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from core.functions import player_hosts, site_settings, source_filters
from core.functions.selfcheck import offs as selfcheck_offs
from core.modules.player import fetch as player_fetch
from core.modules.player import routes

ALLOHA = "https://alloha.yani.tv/?token_movie=70e925553b741b4ba4b06cf78ee994&translation=79&season=1&episode=1"
CVH = "https://ru.yummyani.me/iframeCVH.html?anime_id=1"
KODIK = "https://kodikplayer.com/serial/7963/abc/720p"
# Sibnet приходит от yummy_anime: страница плеера и MP4 с его CDN
SIBNET_PAGE = "https://video.sibnet.ru/shell.php?videoid=1"
SIBNET_MP4 = "https://dv97.sibnet.ru/42/89/31/4289317.mp4?st=abc&e=1700000000"


def reason_of(response):
    """Причина в кадре ошибки (asoplay:frame-error)."""
    return re.search(r'reason:"([a-z_]+)"', response.body.decode("utf-8")).group(1)


def video(url, kind="iframe", quality=None):
    """Видео, как его собирает /src/videos у yummy_anime: адрес, качество, вид, заголовки, имя озвучки."""
    return {"url": url, "quality": quality, "type": kind, "headers": {}, "source_name": "AniLibria"}


class PlayersOff(unittest.TestCase):
    def switched_off(self, *kinds):
        state = site_settings._State()
        state.settings = site_settings.Settings(players_off=tuple(kinds))
        p = patch.object(site_settings, "state", state)
        p.start()
        self.addCleanup(p.stop)

    def test_the_kind_comes_from_the_host_or_the_path(self):
        kinds = {url: player_hosts.player_kind(url) for url in (
            ALLOHA, "https://r504.vkvideo.cloud/0/x/index.m3u8", "https://kodikplayer.com/serial/7963/abc/720p",
            "https://ru.yummyani.me/iframeCVH.html?anime_id=1", "https://video.sibnet.ru/shell.php?videoid=1",
            "https://vk.com/video_ext.php?oid=-1&id=2", "https://example.com/player")}
        # Снятый хост (Sibnet) — не вид: в панели его не включить
        self.assertEqual(list(kinds.values()), ["alloha", "alloha", "kodik", "cvh", None, "vk", None])

    def test_by_default_alloha_is_off_and_left_out_of_the_dubs(self):
        self.assertEqual(site_settings.Settings().players_off, ("alloha",))
        self.switched_off("alloha")
        self.assertTrue(source_filters.unplayable_player_url(ALLOHA))
        self.assertFalse(source_filters.unplayable_player_url("https://kodikplayer.com/serial/7963/abc/720p"))

    def test_an_empty_list_brings_every_player_back(self):
        self.switched_off()
        self.assertFalse(source_filters.unplayable_player_url(ALLOHA))
        self.assertFalse(source_filters.unplayable_player_url("https://vk.com/video_ext.php?oid=-1&id=2"))
        self.assertTrue(source_filters.unplayable_player_url("https://vk.com/clip-1_2"))  # VK — свои правила

    def test_the_frame_and_the_proxy_refuse_a_switched_off_player(self):
        self.switched_off("alloha")
        frame = asyncio.run(routes.frame(None, ALLOHA))  # кадр ошибки: страница перейдёт к другой озвучке
        self.assertEqual((frame.status_code, reason_of(frame)), (403, "player_off"))
        with self.assertRaises(HTTPException) as caught:
            asyncio.run(player_fetch._fetch(None, "https://r504.vkvideo.cloud/0/x/seg1.ts", ALLOHA))
        self.assertEqual((caught.exception.status_code, caught.exception.detail), (403, "player disabled"))

    def test_the_automaton_switches_off_dubs_and_frames_but_not_playing_media(self):
        """Выключенное автоматом (selfcheck/offs.py): в наблюдении сайт его не видит; в act озвучек вида нет, кадр и
        документ Kodik (мимо /player/frame) — кадр ошибки player_off, а медиа прокси не режет; источник — как
        enabled = false."""
        self.switched_off()
        auto = selfcheck_offs.Offs(frozenset({"kodik"}), frozenset({"oldyummy"}))
        with patch.object(selfcheck_offs, "current", auto):
            self.assertFalse(source_filters.unplayable_player_url(KODIK))
            self.assertIn("oldyummy", site_settings.source_order())
            features = {**site_settings.Settings().features, "selfcheck": True}
            site_settings.state.settings = site_settings.Settings(players_off=(), features=features)
            self.assertTrue(source_filters.unplayable_player_url(KODIK))
            self.assertEqual(site_settings.players_view(), {"alloha": "on", "kodik": "off", "cvh": "on", "vk": "on"})
            self.assertEqual((site_settings.source_enabled("oldyummy"), "oldyummy" in site_settings.source_order()),
                             (False, False))
            for response in (asyncio.run(routes.frame(None, KODIK)),
                             asyncio.run(player_fetch._fetch(SimpleNamespace(method="GET"), KODIK, KODIK, frame=True))):
                self.assertEqual((response.status_code, reason_of(response)), (403, "player_off"))
            self.assertFalse(site_settings.player_cut("https://kodikres.com/x/seg1.ts"))

    def test_a_retired_host_is_unplayable_whatever_the_panel_says(self):
        self.switched_off()  # панель включила всё
        for url in (SIBNET_PAGE, "//video.sibnet.ru/shell.php?videoid=1", SIBNET_MP4, "https://SIBNET.RU./v.mp4"):
            self.assertTrue(source_filters.unplayable_player_url(url), url)
        for url in (CVH, KODIK, "https://vk.com/video_ext.php?oid=-1&id=2", "https://notsibnet.ru/shell.php",
                    "https://sibnet.ru.example.com/v.mp4"):
            self.assertFalse(source_filters.unplayable_player_url(url), url)

    def test_sibnet_drops_out_of_a_yummy_anime_video_list(self):
        self.switched_off()
        videos = [video(CVH), video(SIBNET_PAGE), video(KODIK), video(SIBNET_MP4, "mp4", 720)]
        with patch.object(source_filters.adblock, "filter_videos", AsyncMock(side_effect=lambda v: v)) as ads:
            kept = asyncio.run(source_filters.filter_source_videos(videos))
        self.assertEqual(kept, [video(CVH), video(KODIK)])
        ads.assert_awaited_once_with([video(CVH), video(KODIK)])  # реклама проверяется уже без Sibnet

    def test_the_frame_refuses_a_retired_host_first(self):
        self.switched_off()
        for url in (SIBNET_PAGE, SIBNET_MP4):
            with self.assertRaises(HTTPException) as caught:
                asyncio.run(routes.frame(None, url))  # без запроса страницы: снятый хост — отказ раньше всего
            self.assertEqual((caught.exception.status_code, caught.exception.detail), (403, "player disabled"))


if __name__ == "__main__":
    unittest.main()
