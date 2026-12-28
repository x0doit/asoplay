"""
Номера без играемых видео и части одного тайтла MAL (core/functions/title_parts.py, part_videos.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Образец — списки видео api.yani.tv от 25 декабря 2026 у двух тайтлов с MAL 2994 (2 серии по 112 мин), в том же
порядке: у каждого в номере 1 одни и те же 4 видео Kodik обоих фильмов (около 130 и 94 мин), свой VK без длины и
Alloha; в номере 2 только Alloha. Номер, у которого ни одно видео не сыграть, — не в списке; озвучки Alloha — после
Kodik и CVH, перед VK. Части склеиваются, когда сумма их последних номеров равна числу серий MAL; одни и те же видео
частей (по видео с длиной, без длин — по адресам) делятся по длине первой озвучки части. Через разделы /src/search
и /src/episodes — у своего источника с подменённым поиском, списком видео и карточкой каталога. Без сети и без базы.
"""
import asyncio
import json
import time
import unittest
from unittest.mock import AsyncMock, patch

from core.api.sections.sources import search
from core.classes.jikan import catalog as jikan_catalog
from core.functions import (
    native_sources, part_videos, site_settings, source_episodes, source_filters, source_routing, sources, title_parts,
)

KODIK = "https://kodikplayer.com/video/{}/x"
ALLOHA = "https://alloha.yani.tv/?token_movie=1"
VK = "https://ru.yummyani.me/iframeVK.html?id={}"


def video(number, dubbing, url, duration):
    """Запись списка видео в той же форме, что у api.yani.tv (нужные поля)."""
    return {"number": str(number), "data": {"dubbing": dubbing}, "iframe_url": url, "duration": duration}


def kodik(name, duration, number=1):
    """Видео Kodik номера number: адреса у обоих тайтлов одни и те же."""
    ids = {"Субтитры": 119851, "Озвучка В ПОДПОЛЬЕ": 91420, "Озвучка OSLIKt": 58076, "Озвучка UNDERGROUND VOICE": 58075}
    return video(number, name, KODIK.format(ids.get(name, name)), duration)


GOD = [video(1, "Озвучка Дублированная", ALLOHA, 1377), kodik("Субтитры", 5648), kodik("Озвучка В ПОДПОЛЬЕ", 7809),
       video(1, "Озвучка В ПОДПОЛЬЕ", VK.format("139070322_456240978"), 0), kodik("Озвучка OSLIKt", 7860),
       kodik("Озвучка UNDERGROUND VOICE", 5648), video(2, "Озвучка Дублированная", ALLOHA, 1400)]
HEIRS = [video(1, "Озвучка Дублированная", ALLOHA, 1377), kodik("Субтитры", 5648),
         kodik("Озвучка UNDERGROUND VOICE", 5648), video(1, "Озвучка UNDERGROUND VOICE", VK.format("-18381786_1"), 0),
         kodik("Озвучка В ПОДПОЛЬЕ", 7809), kodik("Озвучка OSLIKt", 7860),
         video(2, "Озвучка Дублированная", ALLOHA, 1400)]


def names(videos):
    """Озвучки видео с длинами — по порядку."""
    return [(v["data"]["dubbing"], v["duration"]) for v in videos]


class Parts(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.players_off("alloha")  # как по умолчанию

    def players_off(self, *kinds):
        state = site_settings._State()
        state.settings = site_settings.Settings(players_off=tuple(kinds))
        p = patch.object(site_settings, "state", state)
        p.start()
        self.addCleanup(p.stop)

    def test_a_number_nobody_can_play_is_left_out(self):
        self.assertEqual([n for n, _ in native_sources.numbered(GOD)], [1])  # номер 2 — только Alloha
        self.assertEqual([n for n, _ in source_episodes.numbered(1427, GOD + [kodik("X", 1400, 3)])], [1, 3])
        self.players_off("kodik")  # номер 3 — только Kodik; в номере 1 остаётся VK
        self.assertEqual([n for n, _ in source_episodes.numbered(1427, GOD + [kodik("X", 1400, 3)])], [1])
        self.players_off()
        self.assertEqual([n for n, _ in native_sources.numbered(GOD)], [1, 2])

    async def test_alloha_dubs_go_after_kodik_and_cvh_and_before_vk(self):
        self.players_off()
        groups = {("a", "voice"): [(ALLOHA, 1)], ("v", "voice"): [("https://vk.com/video_ext.php?oid=-1&id=2", 2)],
                  ("k", "voice"): [(KODIK.format(1), 3)], ("c", "voice"): [("//ru.yummyani.me/iframeCVH.html?x=1", 4)]}
        chosen = await source_filters.choose_players(groups)
        self.assertEqual([identity[0] for identity, *_rest in chosen], ["k", "c", "a", "v"])

    def parts(self, *lists):
        return [native_sources.numbered(raw) for raw in lists]

    def test_the_same_videos_split_by_the_first_dub_of_each_part(self):
        joined = part_videos.join(self.parts(GOD, HEIRS), 2)
        self.assertEqual([(num, index) for num, index, _ in joined], [(1, 0), (2, 1)])
        self.assertEqual(names(joined[0][2]), [("Озвучка В ПОДПОЛЬЕ", 7809), ("Озвучка В ПОДПОЛЬЕ", 0),
                                               ("Озвучка OSLIKt", 7860)])
        self.assertEqual(names(joined[1][2]), [("Субтитры", 5648), ("Озвучка UNDERGROUND VOICE", 5648),
                                               ("Озвучка UNDERGROUND VOICE", 0)])
        def shared_vk(raw):
            """Тот же список, но VK без длины — один и тот же у обеих частей."""
            return [v if v["duration"] else {**v, "iframe_url": VK.format("1_1")} for v in raw]

        joined = part_videos.join(self.parts(shared_vk(GOD), shared_vk(HEIRS)), 2)  # общий VK — ни в одной части
        self.assertEqual([names(videos) for _, _, videos in joined],
                         [[("Озвучка В ПОДПОЛЬЕ", 7809), ("Озвучка OSLIKt", 7860)],
                          [("Субтитры", 5648), ("Озвучка UNDERGROUND VOICE", 5648)]])

    def test_no_join_when_the_sum_differs_or_lengths_do_not_split(self):
        self.assertIsNone(part_videos.join(self.parts(GOD, HEIRS), 3))
        self.assertIsNone(part_videos.join(self.parts(HEIRS, HEIRS), 2))  # первые озвучки в одной группе
        no_length = [{**v, "duration": 0} for v in GOD]
        self.assertIsNone(part_videos.join(self.parts(no_length, no_length), 2))

    def test_different_videos_join_as_they_are(self):
        first = [kodik("Озвучка A", 1400), kodik("Озвучка A", 1400, 2)]
        second = [video(1, "Озвучка B", KODIK.format("b1"), 1400), video(2, "Озвучка B", KODIK.format("b2"), 0)]
        for raw in ((first, second), [[{**v, "duration": 0} for v in part] for part in (first, second)]):
            joined = part_videos.join(self.parts(*raw), 4)  # второй раз длин нет ни у одной части: сравнение по адресам
            self.assertEqual([(num, index, len(videos)) for num, index, videos in joined],
                             [(1, 0, 1), (2, 0, 1), (3, 1, 1), (4, 1, 1)])

    async def search(self, results, lists, episodes=2, year=2007, started=None):
        """/src/search у своего источника: поиск отдаёт results, список видео тайтла — lists[id], карточка MAL —
        episodes серий. Ответ раздела."""
        async def call(source, op, run, timeout):
            return await run("direct")

        card = json.dumps({"data": {"episodes": episodes}}).encode()
        with patch.object(source_routing, "source_call", side_effect=call), \
             patch.object(native_sources, "native_search", AsyncMock(side_effect=lambda *a, **k: [
                 {**r, "key": sources.put({"type": "anime", "source": "oldyummy", "anime_id": r.pop("id")})}
                 for r in json.loads(json.dumps(results))])), \
             patch.object(native_sources, "episode_videos", AsyncMock(side_effect=lambda s, i, route: lists[i])), \
             patch.object(jikan_catalog, "fetch", AsyncMock(return_value=(card, "application/json", 200))), \
             patch.object(title_parts.episode_lists, "_lists", {}), \
             patch.dict(sources.NATIVE_SOURCES, {"oldyummy": object()}):
            return await search.search(q="Тетрадь смерти", source="oldyummy", year=year, mal_id=2994)

    async def test_the_search_puts_the_joined_title_first_and_its_episodes_go_in_a_row(self):
        results = [{"id": 1427, "title": "Глазами Бога", "year": 2007, "mal_id": 2994},
                   {"id": 12452, "title": "Наследники L", "year": 2008, "mal_id": 2994}]
        found = await self.search(results[::-1], {1427: GOD, 12452: HEIRS}, year=2008)
        self.assertEqual([(r["title"], r["year"], r.get("parts")) for r in found],
                         [("Глазами Бога", 2008, 2), ("Наследники L", 2008, None), ("Глазами Бога", 2007, None)])
        listed = await search.episodes(key=found[0]["key"], source="oldyummy")
        self.assertEqual([e["num"] for e in listed], [1, 2])
        dubs = await native_sources.native_dubs("oldyummy", listed[1]["key"])
        self.assertEqual([d["name"] for d in dubs], ["Субтитры", "Озвучка UNDERGROUND VOICE"])
        self.assertEqual(len(await self.search(results, {1427: GOD, 12452: HEIRS}, episodes=3)), 2)  # 1 + 1 ≠ 3
        other = [results[0], {**results[1], "mal_id": 2995}]
        self.assertEqual(len(await self.search(other, {1427: GOD, 12452: HEIRS})), 2)  # другой MAL — не часть

    async def test_no_check_once_the_search_used_up_its_time(self):
        with patch.dict(title_parts.LOADERS, {"oldyummy": AsyncMock()}) as loaders:
            same = [{"mal_id": 2994, "key": "a"}, {"mal_id": 2994, "key": "b"}]
            self.assertIsNone(await title_parts.joined("oldyummy", same, 2994, 2007, time.monotonic() - 11))
            loaders["oldyummy"].assert_not_called()
        self.assertIsNone(await asyncio.wait_for(title_parts.joined("oldyummy", same[:1], 2994, 2007,
                                                                    time.monotonic()), 1))


if __name__ == "__main__":
    unittest.main()
