"""
Поиск по-русски в каталоге (core/functions/catalog_ru.py) — отсечка и порядок: «По умолчанию» — порядок Shikimori без
отсечки; любая сортировка — отсечка по смыслу (основы слов запроса в русском названии, служебные слова о виде и частях не
в счёт, ё = е) и порядок как у MAL: без «по возрастанию» — от большего, название — от А до Я, неизвестное меньше любого;
популярность — вторым запросом по id, без search, не больше двух страниц id, пусто — без запроса. Проверено на записанных
живых выдачах (core/tests/fixtures/shikimori_search.json): пять запросов, случай владельца — «Девушки и танки»,
2012–2017, по дате, оба направления, — и формы слов («любовь» — «любви», «влюбилась»). Запросы и пределы —
test_catalog_ru.py. Без сети.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest

from core.functions import catalog_ru
from core.tests.catalog_ru_harness import FIXTURE, OWNER, Base, Shikimori, ids, item


class Cut(Base):
    async def test_by_default_the_order_is_shikimori_s_and_nothing_is_cut(self):
        self.use(Shikimori())
        expected = [x["id"] for page in FIXTURE["pages"][OWNER] for x in page]
        self.assertEqual(ids(await self.everything(OWNER)), expected)
        first = await catalog_ru.search(OWNER, 1)
        self.assertEqual((len(first["data"]), first["pagination"]["last_visible_page"]), (24, 5))

    async def test_any_sort_first_cuts_by_meaning(self):
        self.use(Shikimori())
        kept = {q: len(await self.everything(q, order="start_date"))
                for q in (OWNER, "Атака титанов", "Наруто", "Магическая битва", "любовь")}
        self.assertEqual(kept, {OWNER: 27, "Атака титанов": 23, "Наруто": 30, "Магическая битва": 10, "любовь": 98})

    async def test_word_forms_pass_and_service_words_do_not_cut_the_franchise(self):
        pages = FIXTURE["pages"]
        self.use(Shikimori(pages={**pages, "Наруто фильм": pages["Наруто"], "Наруто фильма": pages["Наруто"],
                                  "Атака титанов OVA": pages["Атака титанов"], "Магическая битва фильм": pages["Магическая битва"]}))
        love = {x["russian"] for x in await self.everything("любовь", order="start_date")}
        for title in ("Влюблённые учёные и научное доказательство любви", "Влюблённые учёные и научное доказательство любви 2",
                      "Так сложно любить отаку", "Эта фарфоровая кукла влюбилась", "Моя возлюбленная забыла свои очки"):
            self.assertIn(title, love)

        async def count(q, kind=None):
            return sum(kind is None or x["kind"] == kind for x in await self.everything(q, order="start_date"))
        self.assertEqual(await count("Наруто фильм", "movie"), 12)  # из 13 фильмов выдачи; 13-й — «Боруто»
        self.assertEqual(await count("Наруто фильма", "movie"), 12)  # служебные — в любой форме
        self.assertEqual(await count("Атака титанов OVA", "ova"), 3)  # из 4: четвёртая — не «Атака титанов»
        self.assertEqual(await count("Магическая битва фильм"), 10)  # вся франшиза, как у «Магическая битва»

    async def test_titles_that_only_look_alike_do_not_pass(self):
        cases = [("танки", "Атака титанов"), ("Наруто", "Инари, лисицы и волшебная любовь"),
                 ("Наруто", "Я стал экстраординарным"), ("Боруто", "Атака титанов: Выбор без сожалений"),
                 (OWNER, "Девять танков"),  # подстрока («тан» в «титанов») или основа короче («дев») их пропустили бы
                 ("мир", "Все умирают"), ("воин", "Среди своих"), ("танки", "Он становится героем"),
                 ("ставка", "Представление"), ("бор", "Собор"), ("дача", "Отдача"), ("вал", "Подвал")]  # у-, с-, пред-, со-,
        # от-, под- нет в PREFIXES: с ними на корпусе прибавились бы одни чужие
        for q, stranger in cases:
            self.use(Shikimori(pages={q: [[item(1, russian=q), item(2, russian=stranger)]]}))
            with self.subTest(q=q, stranger=stranger):
                self.assertEqual(ids(await self.everything(q, order="start_date")), [1])

    async def test_the_cut_reads_only_the_russian_title(self):
        self.use(Shikimori(pages={OWNER: [[item(1), item(2, name="Девушки и танки", russian="Другое")]]}))
        self.assertEqual(ids(await self.everything(OWNER, order="start_date")), [1])

    async def test_e_with_diaeresis_is_e_in_the_cut_and_in_the_title_order(self):
        items = [item(1, russian="Ёлка и жаба"), item(2, russian="Елка и ёж"), item(3, russian="Елка и жук"),
                 item(4, russian="Жаба")]  # без ё = е: «ё» после «ж», «Ёлка» не проходит отсечку «елк»
        self.use(Shikimori(pages={"ёлка": [items]}))
        self.assertEqual(ids(await self.everything("ёлка", order="title")), [2, 1, 3])
        butler = [item(1, russian="Темный дворецкий"), item(2, russian="Тёмный дворецкий 2"), item(3, russian="Дворецкий-демон")]
        self.use(Shikimori(pages={"Тёмный дворецкий": [butler]}))  # без ё = е — один из двух и чужой «Дворецкий-демон»
        self.assertEqual(ids(await self.everything("Тёмный дворецкий", order="title")), [1, 2])

    async def test_when_the_cut_leaves_nothing_the_first_page_by_relevance_is_sorted(self):
        self.use(Shikimori(pages={"кот": [[item(n, f"20{10 + n}-01-01", russian="Собака") for n in range(30)]]}))
        found = await catalog_ru.search("кот", 1, 500, order="start_date")
        self.assertEqual((ids(found["data"]), found["truncated"]), (list(range(23, -1, -1)), True))  # 24 из 30 — не всё


class Order(Base):
    async def test_the_owner_s_case_by_date_both_ways(self):
        self.use(Shikimori())
        newest = await self.everything(OWNER, from_year=2012, to_year=2017, order="start_date")
        oldest = await self.everything(OWNER, from_year=2012, to_year=2017, order="start_date", sort="asc")
        dates = [x["aired_on"] for x in newest]
        self.assertEqual(dates, sorted(dates, reverse=True))
        self.assertEqual([x["aired_on"] for x in oldest], sorted(dates))
        self.assertTrue(all("2012" <= d[:4] <= "2017" for d in dates))
        self.assertNotIn(38429, ids(newest))  # спешл 2018 года со снимка владельца
        full = await catalog_ru.search(OWNER, from_year=2012, to_year=2017, order="start_date")
        self.assertFalse(full["truncated"])  # все 15 тайтлов франшизы — «уточните запрос» не к месту
        self.assertTrue((await catalog_ru.search(OWNER, from_year=2012, to_year=2017))["truncated"])  # без сортировки — 100
        self.assertEqual((ids(newest[:3]), oldest[0]["id"]), ([49153, 33970, 36783], 14131))  # 22.12, 09.12, 11.11.2017

    async def test_directions_follow_mal_and_the_unknown_is_smallest(self):
        items = [item(1, "2014-01-01", "7.5", 12, "z", "Танки б"), item(2, None, "0.0", None, "y", "танки а"),
                 item(3, "2016-05-05", "8.1", 1, "x", "Танки ё")]  # название — русское, как на карточке; ё — как е
        self.use(Shikimori(pages={"танки": [items]}))
        for order, desc, asc in (("start_date", [3, 1, 2], [2, 1, 3]), ("score", [3, 1, 2], [2, 1, 3]),
                                 ("episodes", [1, 3, 2], [2, 3, 1]), ("title", [2, 1, 3], [2, 1, 3])):
            with self.subTest(order=order):
                self.assertEqual(ids(await self.everything("танки", order=order)), desc)
                self.assertEqual(ids(await self.everything("танки", order=order, sort="asc")), asc)
        self.assertEqual(ids(await self.everything("танки", order="title", sort="desc")), [3, 1, 2])

    async def test_popularity_comes_from_a_second_request_by_ids_without_the_text(self):
        self.use(Shikimori())
        found = await self.everything(OWNER, from_year=2012, to_year=2017, order="popularity")
        self.assertEqual(ids(found), FIXTURE["popularity"]["order"])
        self.assertEqual((self.fake.calls[-1]["order"], "search" in self.fake.calls[-1]), ("popularity", False))
        least = await self.everything(OWNER, from_year=2012, to_year=2017, order="popularity", sort="asc")
        self.assertEqual(ids(least), FIXTURE["popularity"]["order"][::-1])

    async def test_popularity_asks_nothing_for_nothing_and_at_most_two_pages_of_ids(self):
        self.use(Shikimori(pages={"кот": [[]]}))
        await self.everything("кот", order="popularity")
        self.assertEqual([c for c in self.fake.calls if "ids" in c], [])  # пусто — без запроса (раньше уходил ids=)
        sets = {f"танки#{g}": [[item(g * 100 + n) for n in range(50)]] for g in (1, 2, 3)}  # три жанра по 50
        self.use(Shikimori(pages=sets, popularity=list(range(400))))
        found = await self.everything("танки", genres=[1, 2, 3], order="popularity")
        asked = [len(c["ids"].split(",")) for c in self.fake.calls if "ids" in c]
        self.assertEqual((len(found), asked), (150, [100, 100]))  # две страницы ранжируют 100, остальные — следом


if __name__ == "__main__":
    unittest.main()
