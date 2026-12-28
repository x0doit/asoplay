"""
Персонажи тайтла для наполнения хранилища (core/functions/image_titles.py characters): первые CHARACTERS картинок;
нет персонажей (404) или их страница больше предела каталога (у персонажей — HTML за 20 МБ) — окончательный ответ «без
персонажей», а не сбой каталога: иначе тайтл бросался бы каждую ночь после трёх попыток. Предел проверяется настоящим
путём каталога (jikan_catalog.fetch — страница MAL больше 20 МБ), так что смена текста отказа не пройдёт молча. Прочие
отказы каталога, и временные «Catalog …» (очередь, срок) тоже, — SourceDown. Без сети: каталог или MAL подменены.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from core.classes import http, http_cache
from core.classes.jikan import php_bridge
from core.functions import image_titles


class Characters(unittest.IsolatedAsyncioTestCase):
    def catalog(self, **kw):
        return patch.object(image_titles.jikan_catalog, "fetch", AsyncMock(**kw))

    async def test_the_first_pictures_come_in_page_order(self):
        data = {"data": [{"character": {"images": {"jpg": {"image_url": f"https://cdn.myanimelist.net/c/{n}.jpg"}}}}
                         for n in range(20)]}
        with self.catalog(return_value=(json.dumps(data).encode(), "application/json", 200)):
            urls = await image_titles.characters(1)
        self.assertEqual(urls, [f"https://cdn.myanimelist.net/c/{n}.jpg" for n in range(image_titles.CHARACTERS)])

    async def test_a_page_over_the_catalog_s_size_limit_is_a_title_without_characters(self):
        page = SimpleNamespace(status_code=200, content=b"<" * 20_000_001, text="")  # персонажи: HTML за 20 МБ
        describe = {"url": "https://myanimelist.net/anime/21/One_Piece/characters", "page_size": 0}
        with patch.object(php_bridge, "call", AsyncMock(return_value=describe)) as bridge, \
                patch.object(http, "request", AsyncMock(return_value=page)), \
                patch.object(http.MAL_LIMIT, "wait", AsyncMock()), \
                patch.object(http_cache, "cache_get", return_value=None), \
                patch.object(http_cache, "cache_put") as put, \
                self.assertLogs("asoplay.images", "INFO"):
            self.assertEqual(await image_titles.characters(21), [])
        self.assertEqual([c.args[0]["mode"] for c in bridge.await_args_list], ["describe"])  # разбирать не стали
        self.assertEqual([c.args[1:] for c in put.call_args_list], [(b"", "text/plain", 502)])  # только отказ на сутки
        with self.catalog(return_value=(b"", "text/plain", 404)):
            self.assertEqual(await image_titles.characters(9), [])

    async def test_other_catalog_failures_are_the_source_s(self):
        for error, refused in ((HTTPException(502, "MyAnimeList connection failed"), False),
                               (HTTPException(503, "Catalog request queue is busy"), False),
                               (HTTPException(504, "Catalog worker timed out"), False),
                               (HTTPException(429, "rate limited"), True)):
            with self.subTest(error=error.detail), self.catalog(side_effect=error), \
                    self.assertRaises(image_titles.SourceDown) as down:
                await image_titles.characters(21)
            self.assertEqual(down.exception.refused, refused)


if __name__ == "__main__":
    unittest.main()
