"""
Поиск по-русски в каталоге (core/functions/catalog_ru.py) — запросы и пределы: фильтры уходят в Shikimori его значениями
(тип, статус, season «от_до», жанры парами: «все» — через запятую, «любой из» — запросом на жанр, не больше трёх по
странице, объединение по местам без повторов; взятые — used_genres, без пары и сверх трёх — ignored_genres); не больше
двух страниц, дальше и за 50-й страницей — truncated. Запасной yummy: его поля, статус, полная страница — truncated;
пауза Shikimori после 429 — сразу yummy, без популярности. Порядок и отсечка — test_catalog_ru_order.py, ветка Jikan
с верхом лет — test_catalog_start_to.py. Без сети.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import patch

from core.functions import catalog_ru, site_settings
from core.tests.catalog_ru_harness import OWNER, Base, Shikimori, ids, item, yummy_item


class Requests(Base):
    async def test_filters_go_to_shikimori_as_its_own_values(self):
        self.use(Shikimori())
        cases = [({"kind": "tv", "status": "airing"}, {"kind": "tv", "status": "ongoing"}),
                 ({"kind": "special", "status": "complete"}, {"kind": "special", "status": "released"}),
                 ({"status": "upcoming"}, {"status": "anons"}),
                 ({"from_year": 2012, "to_year": 2017}, {"season": "2012_2017"}),
                 ({"from_year": 2012}, {"season": "2012_2100"}), ({"to_year": 2017}, {"season": "1900_2017"}),
                 ({"genres": [1]}, {"genre": "1"}), ({"genres": [1, 4], "genres_all": True}, {"genre": "1,4"}),
                 ({"genres": [49]}, {"genre": "539"})]  # Erotica — у Shikimori свой номер
        for filters, sent in cases:
            self.fake.calls.clear()
            await catalog_ru.search("Наруто", **filters)
            with self.subTest(filters=filters):
                self.assertEqual({k: self.fake.calls[0].get(k) for k in sent}, sent)

    async def test_any_of_takes_the_paired_genres_and_says_which(self):
        self.use(Shikimori())
        found = await catalog_ru.search("Наруто", genres=[1, 62, 4, 2])  # 62 — Isekai: у Shikimori пары нет
        self.assertEqual(([c.get("genre") for c in self.fake.calls], found["used_genres"], found["ignored_genres"]),
                         (["1", "4", "2"], [1, 4, 2], [62]))  # три с парой — по запросу, строка назовёт и взятые
        found = await catalog_ru.search("Наруто", genres=[1, 62], genres_all=True)  # «все выбранные» — не наложен один
        self.assertEqual((self.fake.calls[-1].get("genre"), found["used_genres"], found["ignored_genres"]), ("1", [1], [62]))
        found = await catalog_ru.search("Наруто", genres=[62])  # фильтровать нечем — запрос без жанра
        self.assertEqual((self.fake.calls[-1].get("genre"), found["used_genres"], found["ignored_genres"]), (None, [], [62]))

    async def test_any_of_takes_at_most_three_genres_a_page_each_and_names_the_rest(self):
        full = [[item(n) for n in range(k, k + 50)] for k in (0, 50)]  # на любой запрос — две полные страницы
        self.use(Shikimori(pages={"танки": full}, popularity=list(range(100))))
        many = [g for g in range(1, 22) if g != 16]  # 20 жанров с парой
        found = await catalog_ru.search("танки", genres=many, order="popularity")
        self.assertLessEqual(len(self.fake.calls), catalog_ru.ANY_MAX + catalog_ru.PAGES)  # жанры по странице, популярность
        self.assertEqual([c.get("genre") for c in self.fake.calls if "search" in c], ["1", "2", "3"])
        self.assertEqual((found["used_genres"], found["ignored_genres"]), (many[:3], many[3:]))
        self.fake.calls.clear()
        found = await catalog_ru.search("танки", genres=many, genres_all=True, order="popularity")
        self.assertLessEqual(len(self.fake.calls), 2 * catalog_ru.PAGES)  # «все выбранные» — один набор, как было
        self.assertEqual(found["ignored_genres"], [])
        self.fake.calls.clear()
        await catalog_ru.search("танки", genres=[1, 1, 4])  # повтор места не занимает
        self.assertEqual([c.get("genre") for c in self.fake.calls], ["1", "4"])

    async def test_the_union_of_genres_goes_by_places_without_repeats(self):
        a, b, c, d, e = (item(n) for n in range(1, 6))
        self.use(Shikimori(pages={"танки#1": [[a, b, c]], "танки#2": [[b, d, e]]}))
        self.assertEqual(ids(await self.everything("танки", genres=[1, 2])), [1, 2, 4, 3, 5])  # места: a b · (b) d · c e

    async def test_at_most_two_pages_and_a_longer_result_says_so(self):
        self.use(Shikimori())
        found = await catalog_ru.search(OWNER)
        self.assertEqual(([c["page"] for c in self.fake.calls], found["truncated"]), ([1, 2], True))
        self.fake.calls.clear()
        found = await catalog_ru.search("Наруто")  # 31 совпадение — одна страница
        self.assertEqual(([c["page"] for c in self.fake.calls], found["truncated"]), ([1], False))

    async def test_the_pager_stops_at_page_fifty(self):
        self.use(Shikimori(pages={"танки": [[item(n) for n in range(50)], [item(n) for n in range(50, 99)]]}))  # 99
        last = await catalog_ru.search("танки", 50, 1)  # по одному: 99 страниц, маршрут пускает до 50-й
        self.assertEqual((last["pagination"]["last_visible_page"], last["pagination"]["has_next_page"], last["truncated"]),
                         (catalog_ru.LAST_PAGE, False, True))
        pairs = await catalog_ru.search("танки", 50, 2)  # по два — ровно 50 страниц, всё видно
        self.assertEqual((pairs["pagination"]["last_visible_page"], pairs["truncated"]), (50, False))


class Reserve(Base):
    async def test_yummy_stands_in_with_its_own_fields_and_no_genres(self):
        y = yummy_item
        self.use(Shikimori(down=True, yummy=[y(1, "tv", 2012), y(2, "movie", 2015), y(3, "tv", 2019), y(4, "tv", 2014)]))
        found = await catalog_ru.search(OWNER, kind="tv", from_year=2012, to_year=2017, genres=[1], order="start_date")
        self.assertEqual((ids(found["data"]), found["used_genres"], found["ignored_genres"], found["truncated"]),
                         ([4, 1], [], [1], False))

    async def test_yummy_filters_the_status_and_says_when_its_page_is_full(self):
        page = [yummy_item(n, "tv", 2020, "ongoing" if n <= 30 else "released") for n in range(1, 51)]  # 50 — полная
        self.use(Shikimori(down=True, yummy=page))
        found = await catalog_ru.search(OWNER, 1, 500, status="airing")
        self.assertEqual((ids(found["data"]), found["truncated"]), (list(range(1, 31)), True))
        self.use(Shikimori(down=True, yummy=page[:10]))
        self.assertFalse((await catalog_ru.search(OWNER, 1, 500, status="airing"))["truncated"])

    async def test_a_paused_shikimori_goes_to_yummy_at_once_and_asks_no_popularity(self):
        self.use(Shikimori(paused=True, yummy=[yummy_item(1, "tv", 2012), yummy_item(2, "tv", 2014)]))
        found = await catalog_ru.search(OWNER, order="popularity")
        self.assertEqual(ids(found["data"]), [1, 2])
        self.assertEqual(len([c for c in self.fake.calls if "q" not in c]), 1)  # один запрос к Shikimori — и сразу yummy


class Boundaries(Base):
    async def test_years_are_start_years_in_the_card_and_the_filter_alike(self):
        edge = [item(1, "2011-12-31"), item(2, "2012-01-01"), item(3, "2017-12-31"), item(4, "2018-01-01"), item(5, None)]
        self.use(Shikimori(pages={"танки": [edge]}))  # даже если season Shikimori пропустит лишнее, у нас та же проверка
        found = await self.everything("танки", from_year=2012, to_year=2017)
        self.assertEqual([(x["id"], x["aired_on"][:4]) for x in found], [(2, "2012"), (3, "2017")])

    async def test_hidden_titles_are_not_found(self):
        self.use(Shikimori())
        with patch.object(site_settings.state, "flags", site_settings.Flags(hidden=frozenset({14131}))):
            found = await self.everything(OWNER, order="start_date")
        self.assertNotIn(14131, ids(found))


if __name__ == "__main__":
    unittest.main()
