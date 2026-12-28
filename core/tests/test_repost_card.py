"""
Карточка «Поделиться» (core/modules/share_card.py): поля у серии и у тайтла, адреса на SITE_URL, пределы договора
(200, 500, 40, 30 × 4), «1 серия» / «2 серии» / «12 серий»; запасной кадр — постер, длинные адреса, Shikimori без
ответа. Что текст записи и сообщения — только комментарий, проверяет test_repost.py.
Shikimori — подделка cached_fetch; сеть и база не нужны.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import unittest
from unittest.mock import patch
from urllib.parse import quote

from fastapi import HTTPException

from core.classes import http_cache
from core.config.config import SITE_URL
from core.modules import share_card, title_cache

POSTER = "https://cdn.myanimelist.net/images/anime/1179/119897l.jpg"
SHOT = "/system/screenshots/original/a1.jpg?1641663217"
PAGE = {"mal_id": 48736, "slug": "sono-bisque-doll", "title_ru": "Эта фарфоровая кукла влюбилась", "kind": "TV",
        "year": 2022, "episodes_total": 12, "score": 8.11, "poster_url": POSTER}
SHIKI = {"description": "[character=1]Вакана[/character] шьёт [[хина|кукол хина]].[br]" + "Слово " * 120,
         "screenshots": [{"original": SHOT}]}


def _proxy(src):
    return f"{SITE_URL}/proxy/img?url={quote(src, safe='')}"


class ShareCardTests(unittest.TestCase):
    def build(self, info, ep, answer):
        """Карточка через build с подделкой Shikimori: answer — ответ cached_fetch или исключение."""
        calls = []

        async def fetch(method, url, **kwargs):
            calls.append((method, url, kwargs.get("ttl")))
            if isinstance(answer, Exception):
                raise answer
            return answer

        with patch.object(http_cache, "cached_fetch", side_effect=fetch):
            return asyncio.run(share_card.build(info, ep)), calls

    def test_episode_and_title_cards_carry_the_contract_fields_within_limits(self):
        card, calls = self.build(PAGE, 1, (json.dumps(SHIKI).encode(), "application/json", 200))
        self.assertEqual(calls, [("GET", f"{http_cache.SHIKI_ORIGIN}/api/animes/48736", 86400)])  # кеш /shiki/anime
        description = card.pop("description")
        self.assertEqual(card, {
            "url": title_cache.canonical_url(48736, "sono-bisque-doll") + "?ep=1&chat=0",
            "title": "Эта фарфоровая кукла влюбилась", "image": _proxy(http_cache.SHIKI_ORIGIN + SHOT),
            "badge": "1 серия", "facts": ["ТВ-сериал", "2022", "12 серий", "★ 8,1"], "action": "Смотреть 1 серию",
            "icon": "play"})
        self.assertTrue(card["url"].startswith(SITE_URL + "/") and card["image"].startswith(SITE_URL + "/"))
        self.assertTrue(description.startswith("Вакана шьёт кукол хина. Слово Слово"))  # без BB-кодов
        self.assertTrue(len(description) <= 500 and description.endswith("Слово…"), description[-20:])
        movie = {**PAGE, "title_ru": "Длинное название " * 20, "kind": "Movie", "episodes_total": 1, "score": None}
        card = share_card.card(movie, 0, None)
        self.assertEqual((card["url"], card["facts"], card["action"]),
                         (title_cache.canonical_url(48736, "sono-bisque-doll"), ["Фильм", "2022"], "Смотреть"))
        self.assertTrue(len(card["title"]) <= 200 and card["title"].endswith(" Длинное…"))
        self.assertNotIn("badge", card)
        top = share_card.card({**PAGE, "kind": "к" * 40}, 10000, None)  # серия до 10 000 — в пределах 40 и 30
        self.assertEqual((top["badge"], top["action"], len(top["facts"][0]), len(top["facts"])),
                         ("10000 серия", "Смотреть 10000 серию", 30, 4))
        self.assertEqual([share_card.card({**PAGE, "episodes_total": n}, 0, None)["facts"][2] for n in (1, 2, 12, 21)],
                         ["1 серия", "2 серии", "12 серий", "21 серия"])

    def test_without_frames_or_shikimori_the_card_falls_back_to_the_poster_and_no_description(self):
        for answer in (HTTPException(503, "upstream rate limited"), (b"{}", "application/json", 404), (b"x", "", 200)):
            card, _calls = self.build(PAGE, 5, answer)
            self.assertEqual((card["image"], "description" in card), (_proxy(POSTER), False), answer)
        english = {"description": "A shy boy sews dolls.", "screenshots": []}
        self.assertEqual(share_card.card(PAGE, 5, english)["image"], _proxy(POSTER))
        self.assertNotIn("description", share_card.card(PAGE, 5, english))
        long_shot = {"screenshots": [{"original": "/s/" + "a" * 300 + ".jpg"}]}
        long_page = {**PAGE, "slug": "s" * 300, "poster_url": "https://cdn.myanimelist.net/" + "p" * 300}
        self.assertEqual(share_card.card(PAGE, 5, long_shot)["image"], _proxy(POSTER))
        card = share_card.card(long_page, 5, long_shot)
        self.assertNotIn("image", card)
        self.assertEqual(card["url"], f"{SITE_URL}/anime/48736?ep=5&chat=0")


if __name__ == "__main__":
    unittest.main()
