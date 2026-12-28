"""
Адреса в тексте ошибки для журнала прокси плеера: query и фрагмент срезаются ровно как прежним выражением, но
проходом вперёд — без квадратичного времени на длинной серии букв и на повторе «a://b://…».

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import random
import re
import time
import unittest

from core.modules.player import urls

OLD = re.compile(r"([a-z][a-z0-9+.-]*://[^\s'\"?#]*)[?#][^\s'\"]*", re.I)
# Знаки схемы, буквы с особым регистром Юникода (U+017F и U+212A — под re.I это s и k), разделители, пробел без разрыва
TOKENS = ["a", "Z", "1", "+", ".", "-", "://", ":", "/", "?", "#", " ", "'", '"', "\n", "http", "HTTPS", "x=1", "&",
          chr(0x17F), chr(0x212A), chr(0xA0), "token=SECRET"]


class SameAsBefore(unittest.TestCase):
    def test_random_texts(self):
        rng = random.Random(1129)
        for _ in range(5000):
            text = "".join(rng.choice(TOKENS) for _ in range(rng.randint(0, 40)))
            self.assertEqual(urls._without_query(text), OLD.sub(r"\1", text), repr(text))

    def test_named_texts(self):
        named = ["1https://x?q", "a" + "1" * 40 + "://h?q", "https://h/p?t=1 x", "a://b://c?d", "no url here",
                 "https://h#frag", "HTTPS://H/?Q", chr(0x17F) + "://x?y", "x 'https://h?q' y", 'a "http://h/?q"',
                 "bad redirect: https://h/a?t=1&u=2, then https://g/b#c", "a://b c://d?e", "1://x?q", "a:://b?q",
                 "https://h?", "://x?y", "ftp+x.y-z://h?q"]
        for text in named:
            self.assertEqual(urls._without_query(text), OLD.sub(r"\1", text), repr(text))
        self.assertEqual(urls._without_query("Location: https://cdn.test/v.mp4?token=SECRET&e=1 refused"),
                         "Location: https://cdn.test/v.mp4 refused")


class LinearTime(unittest.TestCase):
    # Прежнее выражение шло бы на первых трёх входах ~40 с (по n² от замеров: 16 000 букв — 1,4 с, a:// и 4000 b:// —
    # 0,46 с); «1://» без буквы прежнее проходило линейно — здесь он проверяет, что и шаг без схемы не смотрит путь.
    # Замер 30.11: код ≤ 38 мс; прежнее выражение и мутации — 15–45 с (по n²); запас в обе стороны от ~5×
    LIMIT = 3.0

    def test_bad_texts(self):
        cases = {"letters without ://": "a" * 90_000, "a://b://… without ? or #": "a://" + "b://" * 38_000,
                 "a://b://… ending in a space": "a://" + "b://" * 38_000 + " end", "1://… without a letter": "1://" * 60_000}
        for name, text in cases.items():
            with self.subTest(case=name):
                started = time.perf_counter()
                urls._without_query(text)
                self.assertLess(time.perf_counter() - started, self.LIMIT)


if __name__ == "__main__":
    unittest.main()
