"""
Кадр CVH без видео серии уступает следующему плееру озвучки: выбор плеера в /src/dubs у yummy_anime и oldyummy и
видео по ключу озвучки в /src/videos (core/api/sections/sources/media.py, source_filters.choose_players).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Источник и фильтр рекламы подменены; ответы API CVH — в player_client._send (cvh_harness).
"""
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from core.api.sections.sources import media
from core.functions import source_filters
from core.functions import sources as source_registry  # у проверок есть свои переменные sources
from core.modules.player import client as player_client, cvh as player_cvh, cvh_check
from core.tests.cvh_harness import BOGUS, CVH, KODIK, Api, Base, guard, playlist, trip_player_client


def setUpModule():
    """Клиент плеера без подмены — AssertionError, а не выход в сеть."""
    trip_player_client()


class Dubs(Base):
    async def dubs(self, source, entries, api):
        """Озвучки серии у source (yummy_anime — anicli-api, oldyummy — свой) на подставном API CVH api."""
        source_registry._NEXT.clear()
        if source == "oldyummy":
            episode = {"source": "oldyummy", "dubs": [{"data": {"dubbing": n}, "iframe_url": u} for n, u in entries]}
            key_of = lambda dub: dub["iframe_url"]  # noqa: E731
        else:
            episode = SimpleNamespace(a_get_sources=AsyncMock(
                return_value=[SimpleNamespace(title=n, url=u) for n, u in entries]))
            key_of = lambda dub: dub.url  # noqa: E731
        with patch.object(source_registry, "get", return_value=episode), \
             patch.object(source_registry, "put", side_effect=key_of), \
             patch.dict(source_registry.NATIVE_SOURCES, {"oldyummy": object()}), \
             patch.object(source_registry, "guard_source", AsyncMock(side_effect=guard)), \
             patch.object(media.dub_names, "note"), \
             patch.object(player_client, "_send", AsyncMock(side_effect=api.send)):
            return await media.dubs_for_episode("episode", source)

    async def test_cvh_without_video_gives_way_to_the_next_player_of_the_dub(self):
        entries = [("AniLibria", CVH), ("AniLibria", KODIK), ("AniDub", KODIK + "?d=1")]
        for source in ("yummy_anime", "oldyummy"):
            with self.subTest(source):
                cvh_check._seen.clear()
                api = Api(body=playlist())
                dubs = await self.dubs(source, entries, api)
                self.assertEqual([(d["name"], d["key"]) for d in dubs],
                                 [("AniLibria", KODIK), ("AniDub", KODIK + "?d=1")])
                self.assertEqual(len(api.calls), 1)

    async def test_an_address_without_scheme_is_asked_as_the_frame_gets_it(self):
        # old.yummyani.me даёт адреса «//…»; кадр получает их с https (native_videos) — проверка спрашивает тот же
        # плейлист, что и кадр: по anime_id из адреса, от нашей страницы тайтла (cvh.api_headers)
        api = Api(body=playlist())
        dubs = await self.dubs("oldyummy", [("AniLibria", CVH[len("https:"):]), ("AniLibria", KODIK)], api)
        self.assertEqual([d["key"] for d in dubs], [KODIK])
        self.assertTrue(api.calls[0][0].endswith("&id=4224"))
        self.assertEqual(api.calls[0][1], player_cvh.api_headers("4224"))

    async def test_a_dub_with_nothing_but_cvh_without_video_is_not_shown_and_a_failure_is_no_500(self):
        apis = {"504": Api(status=504), "charset=bogus": Api(raw=b'{"items": []}', headers=BOGUS),
                "any exception": Api(error=RuntimeError("boom"))}
        for source in ("yummy_anime", "oldyummy"):
            for name, api in apis.items():
                with self.subTest(source=source, api=name):
                    cvh_check._seen.clear()
                    dubs = await self.dubs(source, [("AniLibria", CVH), ("AniDub", KODIK)], api)
                    self.assertEqual([d["name"] for d in dubs], ["AniDub"])

    async def test_cvh_with_video_stays_and_keeps_the_next_players_of_its_dub(self):
        for source in ("yummy_anime", "oldyummy"):
            with self.subTest(source):
                cvh_check._seen.clear()
                api = Api(body=playlist({"episode": 2, "vkId": "77"}))
                dubs = await self.dubs(source, [("AniLibria", KODIK), ("AniLibria", CVH)], api)
                self.assertEqual([d["key"] for d in dubs], [CVH])
                nexts = source_registry.next_of(CVH)
                self.assertEqual([p["iframe_url"] if isinstance(p, dict) else p.url for p in nexts], [KODIK])


class Videos(Base):
    async def videos(self, source, players, api):
        """Видео по ключу «dub» (первый из players) у source, следующие плееры озвучки — остальные."""
        store = {"dub": players[0]}
        source_registry._NEXT.clear()

        def put(obj):
            store[f"k{len(store)}"] = obj
            return f"k{len(store) - 1}"

        source_registry.link_next("dub", players[1:])
        with patch.object(source_registry, "get", side_effect=lambda key: store[key]), \
             patch.object(source_registry, "put", side_effect=put), \
             patch.dict(source_registry.NATIVE_SOURCES, {"oldyummy": object()}), \
             patch.object(source_registry, "guard_source", AsyncMock(side_effect=guard)), \
             patch.object(source_filters.adblock, "filter_videos", AsyncMock(side_effect=lambda found: found)), \
             patch.object(player_client, "_send", AsyncMock(side_effect=api.send)):
            return [(v["url"], v["type"]) for v in await media.videos("dub", source)]

    def players(self, source, *urls):
        """Плееры одной озвучки у source по адресам urls."""
        if source == "oldyummy":
            return [{"type": "dub", "source": "oldyummy", "iframe_url": u, "name": "AniLibria"} for u in urls]
        return [SimpleNamespace(url=u, title="AniLibria", get_videos=Mock()) for u in urls]

    async def test_cvh_key_without_video_gives_the_next_player_or_nothing(self):
        for source in ("yummy_anime", "oldyummy"):
            with self.subTest(source):
                cvh_check._seen.clear()
                found = await self.videos(source, self.players(source, CVH, KODIK), Api(body=playlist()))
                self.assertEqual(found, [(KODIK, "iframe")])
                cvh_check._seen.clear()
                self.assertEqual(await self.videos(source, self.players(source, CVH), Api(status=504)), [])

    async def test_cvh_key_with_video_gives_its_frame(self):
        for source in ("yummy_anime", "oldyummy"):
            with self.subTest(source):
                cvh_check._seen.clear()
                api = Api(body=playlist({"episode": 2, "vkId": "77"}))
                self.assertEqual(await self.videos(source, self.players(source, CVH, KODIK), api), [(CVH, "iframe")])


if __name__ == "__main__":
    unittest.main()
