"""
Русское описание страницы тайтла: кеш пишет русское описание Shikimori без BB-кодов, а без него — описание каталога;
Shikimori не ответил — прежнее описание остаётся, если оно русское. В head (description, og:description, JSON-LD) и в
<noscript> — только русский текст: описание, нет его — фраза из фактов (вид, год, серии с окончанием, жанры, студия;
пустые части выпадают); описание каталога остаётся в #av-preload для приложения. Карточка «Поделиться» чистит
описание тем же. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import json
import re
import unittest
from unittest.mock import AsyncMock, patch

from core.classes import http_cache
from core.classes.jikan import catalog as jikan_catalog
from core.modules import share_card, title_cache, title_render

JIKAN = {"data": {"mal_id": 1535, "title": "Death Note", "title_english": "Death Note", "synopsis": "A notebook.",
                  "year": 2006, "type": "TV", "episodes": 37, "genres": [{"name": "Mystery"}],
                  "studios": [{"name": "Madhouse"}]}}
SHIKI_RU = "[b]Лайт[/b] находит [[тетрадь смерти|тетрадь]].[br]Её уронил [character=1]Рюк[/character]."
RU = "Лайт находит тетрадь.\nЕё уронил Рюк."


class Description(unittest.IsolatedAsyncioTestCase):
    async def stored(self, shiki, old=None):
        """synopsis, который fetch_and_store пишет в кеш: shiki — карточка Shikimori или None (сбой), old — запись."""
        async def jikan(path, timeout=10):
            return json.dumps(JIKAN).encode(), "application/json", 200
        fetch = (AsyncMock(side_effect=OSError("shikimori is down")) if shiki is None
                 else AsyncMock(return_value=(json.dumps(shiki).encode(), "application/json", 200)))
        stored = []
        with patch.object(jikan_catalog, "fetch", jikan), patch.object(http_cache, "cached_fetch", fetch), \
                patch.object(http_cache, "cache_get", return_value=(b"", "application/json", 200)), \
                patch.object(title_cache, "load_cached", return_value=old), \
                patch.object(title_cache, "store_title", side_effect=lambda p, **_: stored.append(p) or {"slug": "x"}):
            await title_cache.fetch_and_store(1535)
        return stored[0]["synopsis"]

    async def test_the_cache_keeps_the_russian_description_of_shikimori(self):
        self.assertEqual(await self.stored({"russian": "Тетрадь смерти", "description": SHIKI_RU}), RU)
        self.assertEqual(await self.stored({"russian": "Тетрадь смерти", "description": "[i]Only English[/i]"}),
                         "A notebook.")
        self.assertEqual(await self.stored({"russian": "Тетрадь смерти", "description": None}), "A notebook.")
        self.assertEqual(await self.stored(None, old={"title_ru": "Тетрадь смерти", "synopsis": RU}), RU)
        self.assertEqual(await self.stored(None, old={"title_ru": "Тетрадь смерти", "synopsis": "Old."}), "A notebook.")
        self.assertEqual(share_card.card({"mal_id": 1535, "slug": "death-note"}, 0, {"description": SHIKI_RU})
                         ["description"], "Лайт находит тетрадь. Её уронил Рюк.")

    def test_the_head_and_noscript_are_russian_and_the_preload_keeps_the_cached_text(self):
        info = {"mal_id": 1535, "slug": "death-note", "title_ru": "Тетрадь смерти", "title_en": "Death Note",
                "synopsis": "A notebook.", "year": 2006, "kind": "TV", "episodes_total": 37,
                "genres": ["Mystery", "Supernatural", "Unknown"], "studios": "Madhouse"}
        facts = ("Тетрадь смерти — ТВ-сериал 2006 года, 37 серий. Детектив, сверхъестественное. Студия Madhouse. "
                 "Смотреть онлайн.")
        cases = [(info, facts), ({**info, "synopsis": RU}, RU),
                 ({**info, "episodes_total": 21, "studios": "A, B"}, facts.replace("37 серий", "21 серия")
                  .replace("Студия Madhouse", "Студии A, B")),
                 ({**info, "kind": "Movie", "year": None, "genres": [], "studios": ""},
                  "Тетрадь смерти — фильм. Смотреть онлайн.")]
        for data, want in cases:
            page = title_render.render_title_page(data).body.decode()
            head, body = page.split("</head>", 1)
            app = body.split('<script id="av-preload"', 1)[1]
            line = " ".join(want.split())  # meta и og:description — в одну строку
            self.assertIn(f'<meta name="description" content="{line}" />', head)
            self.assertIn(f'<meta property="og:description" content="{line}">', head)
            ld = re.search(r'<script type="application/ld\+json">(.*?)</script>', head).group(1)
            self.assertEqual(json.loads(ld)["description"], want)
            self.assertIn(f"<p>{want}</p>", body.split("</noscript>", 1)[0])
            self.assertNotIn("A notebook.", page.replace(app, ""))
            self.assertIn(json.dumps(data["synopsis"], ensure_ascii=False), app)


if __name__ == "__main__":
    unittest.main()
