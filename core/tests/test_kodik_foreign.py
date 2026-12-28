"""
Разметка другой озвучки Kodik (жалоба #25 (ii)): выбор (core/modules/player/kodik_choice.py) и ответ
/player/kodik-marks (core/modules/player/kodik_foreign.py) с подменённым чтением документов.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import unittest
from unittest.mock import patch

from anicli_api.source.yummy_anime import Episode
from fastapi import HTTPException

from core.functions import sources
from core.modules.player import kodik_closed, kodik_foreign
from core.modules.player.kodik_choice import choose

OP = [42, 134]


def rec(duration: float, opening: list | None = OP, ending: list | None = None) -> dict:
    """Запись озвучки с разметкой и длиной серии."""
    return {"opening": opening, "ending": ending, "duration": duration}


class Choose(unittest.TestCase):
    """Правило выбора по записям."""

    def test_rules(self):
        """±1 с, ближайшая, 2 с, одна годная, признак копии, эндинги, отрезок дальше d, none и unknown."""
        cases = [
            ([rec(1421), rec(1421.5, [10, 20])], ("ok", OP, None)),  # вторая дальше ±1 с — не годна
            ([rec(1420.9, [40, 133]), rec(1420.2)], ("ok", OP, None)),  # ближайшая; расхождение 2 с — опенинг есть
            ([rec(1420.1), rec(1420.5, [45, 134])], ("ok", None, None)),  # начала разошлись на 3 с
            ([rec(1420), "none", "unknown"], ("ok", OP, None)),  # одна годная
            ([rec(1420), rec(1400, [42.5, 134])], ("ok", None, None)),  # опенинг один, длины разные — копия
            ([rec(1420, ending=[1300, 1410]), rec(1420.5, ending=[1301, 1410])], ("ok", OP, [1300, 1410])),
            ([rec(1420, ending=[1300, 1410]), rec(1420.5, ending=[1310, 1415])], ("ok", OP, [1310, 1415])),
            ([rec(1420, ending=[1300, 1430])], ("ok", OP, None)),  # конец эндинга дальше d
            (["none", rec(1500)], ("none", None, None)),
            (["unknown", rec(1500)], ("unknown", None, None)),
        ]
        got = [tuple(choose(1420, records).values()) for records, _ in cases]
        self.assertEqual(got, [expected for _, expected in cases])


class Answer(unittest.TestCase):
    """Ответ маршрута: проверки до запросов, документы серии, срок и кеш."""

    def setUp(self):
        """Чистые кеш и пределы."""
        kodik_foreign._state = kodik_foreign._State()

    def test_checks_documents_deadline_and_cache(self):
        """Плохие key и d — 400 без чтений; документы — Kodik из ключа, по одному, без открытого; не готовое к сроку —
        «unknown», но дочитывается в кеш: второй ответ — без чтений; серия yummy_anime (класс библиотеки) с теми же
        видео — тот же ответ из кеша; закрытой части нет — «unknown» без чтений."""
        key, yummy, reads = "a" * 32, "c" * 32, []
        page = "https://play.example/season/3/open/720p?episode=2"
        dubs = [
            {"iframe_url": "//kodikplayer.com/season/1/studio/720p?episode=2&b=1"},
            {"iframe_url": "https://kodikplayer.com/season/1/studio/720p?b=1&episode=2"},
            {"iframe_url": "https://kodikplayer.com/season/2/slow/720p?episode=2"},
            {"iframe_url": "https://kodikplayer.com/season/3/open/720p?episode=2"},
            {"iframe_url": "https://example.test/iframecvh.html"},
        ]
        episode = {"type": "episode", "source": "oldyummy", "dubs": dubs}
        series = Episode(title="Episode", ordinal=2, sync_api=None, async_api=None, data=dubs)

        def get(asked):
            """Серии под ключами key (oldyummy) и yummy (yummy_anime); другие ключи забыты."""
            if asked not in (key, yummy):
                raise HTTPException(410)
            return episode if asked == key else series

        async def read(address):
            """Подмена чтения: StudioBand — разметка, slow — без неё и дольше срока."""
            reads.append(address)
            if "slow" in address:
                await asyncio.sleep(0.2)
                return "none"
            return rec(1420.0)

        async def scenario():
            """Плохие запросы, первый ответ, дочитывание и второй ответ."""
            bad = []
            for args in (("nope", "1420"), ("b" * 32, "1420"), (key, "59"), (key, "nan"), (key, "inf"), (key, "x")):
                try:
                    await kodik_foreign.answer(args[0], "", args[1])
                except HTTPException as exc:
                    bad.append(exc.status_code)
            first = await kodik_foreign.answer(key, page, "1420")
            await asyncio.sleep(0.3)
            second = await kodik_foreign.answer(key, page, "1420")
            return bad, first, second, await kodik_foreign.answer(yummy, page, "1420")

        with patch.object(sources, "get", get), patch.object(kodik_foreign, "_read", read), \
                patch.object(kodik_foreign, "DEADLINE", 0.05), patch.object(kodik_closed, "ready", lambda: True):
            bad, first, second, third = asyncio.run(scenario())
            with patch.object(kodik_closed, "ready", lambda: False):
                fourth = asyncio.run(kodik_foreign.answer(key, page, "1420"))
        ok = {"state": "ok", "opening": OP, "ending": None}
        self.assertEqual([bad, first, second, third, fourth, reads], [[400] * 6, ok, ok, ok, {
            "state": "unknown", "opening": None, "ending": None}, [
            "https://kodikplayer.com/season/1/studio/720p?episode=2&b=1",
            "https://kodikplayer.com/season/2/slow/720p?episode=2"]])
        self.assertEqual(sorted(kodik_foreign._state.cache), [
            "kodikplayer.com/season/1/studio/720p?b=1&episode=2", "kodikplayer.com/season/2/slow/720p?episode=2"])


if __name__ == "__main__":
    unittest.main()
