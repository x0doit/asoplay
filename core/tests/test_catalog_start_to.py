"""
Латиница с текстом и верхом лет (core/classes/jikan/catalog.py, start_to): год — по дате начала, как в карточке, и режет
его наш каталог до нарезки страниц; точный проход — не больше START_TO_EXACT страниц MAL, дальше добор с end_date (новое
отсекает MAL, год начала — мы) без повторов и после найденного, только если точного не хватило; всего не больше
START_TO_PAGES страниц; был добор — «не всё» (он не видит кончившиеся позже верха); без верха лет потолка нет; начало
позже верха — 400. Без сети.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from core.classes import http
from core.classes.jikan import catalog as jikan_catalog


class JikanBranch(unittest.IsolatedAsyncioTestCase):
    """Латиница с текстом: верх лет — start_to, его режет наш каталог (core/classes/jikan/catalog.py)."""

    async def asyncSetUp(self):
        # Без сети: подмена _native, ушедшая не в тот модуль (catalog берёт его из pages), упадёт здесь, а не пойдёт в MAL
        self.enterContext(patch.object(http, "get_client", new=AsyncMock(side_effect=AssertionError("сеть из проверки"))))

    async def catalog(self, native, params):
        with patch.object(jikan_catalog, "_native", side_effect=native), patch.object(jikan_catalog, "_hidden", lambda m: False):
            return await jikan_catalog.catalog("anime", params)

    async def test_with_text_the_jikan_branch_cuts_by_start_year_on_our_side(self):
        rows = [{"mal_id": n, "start_date": d, "year": int(d[:4]) if d else None}
                for n, d in ((1, "2017-12-31T00:00:00+00:00"), (2, "2018-01-01T00:00:00+00:00"), (3, None), (4, "2012-01-01"))]
        sent = []

        async def native(path, params):
            sent.append(params)
            return {"data": rows, "has_next_page": False}
        found = (await self.catalog(native, {"q": "girls und panzer", "start_date": "2012-01-01", "start_to": "2017-12-31"}))
        self.assertEqual([(x["mal_id"], x["year"]) for x in found["data"]], [(1, 2017), (4, 2012)])  # год начала
        self.assertNotIn("start_to", sent[0])  # в MAL верх лет не уходит: его end_date — конец показа

    async def test_top_without_a_top_year_keeps_rows_with_mal_month_dates(self):
        # Строки топа MAL — с датой «Apr 2013»: без верха лет её не сравнивают. С 4b1c7e2 сравнивали со строкой «9999»,
        # топ пустел до тайтлов без даты, а каталог листал MAL до таймаута (504 на главной и /top)
        dates = ((16498, "Apr 2013"), (1535, "Oct 2006"), (5114, "Apr 2009"), (62516, "2027"), (61006, None))
        rows = [{"mal_id": n, "start_date": d} for n, d in dates]
        sent = []

        async def native(path, params):
            sent.append((path, params["page"]))
            return {"data": rows, "has_next_page": params["page"] < 5}
        with patch.object(jikan_catalog, "_native", side_effect=native), \
                patch.object(jikan_catalog, "_hidden", lambda m: False):
            found = await jikan_catalog.catalog("top/anime", {"limit": "3", "filter": "bypopularity"})
        self.assertEqual([x["mal_id"] for x in found["data"]], [16498, 1535, 5114])  # настоящий топ, по порядку
        self.assertEqual(sent, [("top/anime", 1)])  # одна страница MAL

    async def test_start_to_cuts_before_the_pages_are_sliced(self):
        async def native(path, params):  # на каждой странице MAL половина строк — выше верха лет
            n = params["page"]
            return {"data": [{"mal_id": n * 100 + i, "start_date": "2001-01-01" if i % 2 else "2020-01-01"} for i in range(50)],
                    "has_next_page": n < 3}
        pages = [(await self.catalog(native, {"q": "love", "start_to": "2010-12-31", "page": p}))["data"] for p in (1, 2)]
        kept = [n * 100 + i for n in (1, 2, 3) for i in range(1, 50, 2)]
        self.assertEqual([x["mal_id"] for page in pages for x in page], kept[:48])  # на стыке страниц ни потерь, ни повторов

    async def test_newest_first_with_a_top_year_is_topped_up_with_end_date(self):
        # Модель MAL для «love», новые сначала: с 2011 года по 60 тайтлов в год (5 из 2026-го ещё идут), раньше — по 10;
        # end_date у MAL — конец показа ≤ даты, идущие тоже
        pool = [{"mal_id": y * 100 + n, "start_date": f"{y}-{n % 12 + 1:02d}-01",
                 "end": None if y == 2026 and n < 5 else f"{y + (1 if y > 2010 else 3)}-01-01"}
                for y in range(2026, 1960, -1) for n in range(60 if y > 2010 else 10)]
        sent = []

        async def native(path, params):
            sent.append(params)
            rows = [x for x in pool if "end_date" not in params or x["end"] is None or x["end"] <= params["end_date"]]
            return {"data": rows[(params["page"] - 1) * 50:params["page"] * 50], "has_next_page": len(rows) > params["page"] * 50}
        for top in ("2010", "2022"):  # на HEAD — 24 строки с одной страницы, в v5 — пусто после пяти
            sent.clear()
            found = await self.catalog(native, {"q": "love", "start_to": f"{top}-12-31", "order_by": "start_date"})
            years = [x["start_date"][:4] for x in found["data"]]
            with self.subTest(top=top):
                self.assertEqual((len(years), max(years) <= top, years == sorted(years, reverse=True), found.get("truncated")),
                                 (24, True, True, True))  # добор был — «не всё»: начавшиеся до верха и кончившиеся позже он не видит
                self.assertLessEqual(len(sent), jikan_catalog.START_TO_PAGES)
                self.assertEqual([("end_date" in s) for s in sent[jikan_catalog.START_TO_EXACT:]], [True])  # добор с end_date

    async def test_the_top_up_follows_what_was_found_without_repeats(self):
        async def native(path, params):  # по оценке: точный проход находит по две строки на страницу, добор — их же и новые
            if "end_date" in params:
                return {"data": [{"mal_id": n * 100 + i, "start_date": "2005-01-01"} for n in (1, 2, 3) for i in (0, 1)]
                        + [{"mal_id": 900 + i, "start_date": "2004-01-01"} for i in range(10)], "has_next_page": False}
            n = params["page"]
            return {"data": [{"mal_id": n * 100 + i, "start_date": "2005-01-01" if i < 2 else "2020-01-01"} for i in range(50)],
                    "has_next_page": True}
        found = await self.catalog(native, {"q": "love", "start_to": "2010-12-31", "order_by": "score"})
        self.assertEqual([x["mal_id"] for x in found["data"]], [100, 101, 200, 201, 300, 301, *range(900, 910)])
        self.assertEqual((found["truncated"], found["pagination"]["has_next_page"]), (True, False))  # добор был — «не всё»

    async def test_no_top_up_when_the_exact_pass_was_enough(self):
        sent = []

        async def native(path, params):  # на первой же странице 30 строк внутри лет
            sent.append(params)
            return {"data": [{"mal_id": i, "start_date": "2005-01-01" if i < 30 else "2020-01-01"} for i in range(50)],
                    "has_next_page": True}
        found = await self.catalog(native, {"q": "love", "start_to": "2010-12-31", "order_by": "score"})
        self.assertEqual((len(sent), "end_date" in sent[0], len(found["data"]), "truncated" in found), (1, False, 24, False))

    async def test_the_top_up_takes_the_earlier_of_the_two_bounds(self):
        bounds = []

        async def native(path, params):
            bounds.append(params.get("end_date"))
            return {"data": [], "has_next_page": True}
        await self.catalog(native, {"q": "love", "start_to": "2010-12-31", "end_date": "2008-12-31"})
        self.assertEqual(bounds[-1], "2008-12-31")  # добор — по меньшему из верхов

    async def test_at_most_so_many_pages(self):
        sent = []

        async def native(path, params):  # каждая строка выше верха лет, и MAL с end_date не помогает
            sent.append((params["page"], "end_date" in params))
            return {"data": [{"mal_id": params["page"] * 100 + n, "start_date": "2020-01-01", "rating": "Rx - Hentai"}
                             for n in range(50)], "has_next_page": params["page"] < 8}
        found = await self.catalog(native, {"q": "love", "start_to": "1995-12-31", "order_by": "start_date"})
        exact, rest = jikan_catalog.START_TO_EXACT, jikan_catalog.START_TO_PAGES - jikan_catalog.START_TO_EXACT
        self.assertEqual(sent, [(n, False) for n in range(1, exact + 1)] + [(n, True) for n in range(1, rest + 1)])
        self.assertEqual((found["data"], found["truncated"], found["pagination"]["has_next_page"]), ([], True, False))
        sent.clear()
        found = await self.catalog(native, {"q": "love", "sfw": "true"})  # без верха лет — потолка нет
        self.assertEqual((len(sent), found["data"], "truncated" in found), (8, [], False))

    async def test_a_start_after_the_top_year_is_400(self):
        with self.assertRaises(HTTPException) as error:  # «с 2017 по 2012» — как с end_date, до сети
            await jikan_catalog.catalog("anime", {"q": "love", "start_date": "2017-01-01", "start_to": "2012-12-31"})
        self.assertEqual(error.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
