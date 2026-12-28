"""
Переписка страниц и стилей прокси плеера за один проход: куски страницы, место моста и url(…) — те же, что давали
регулярные выражения раньше, а незакрытые теги, url( и серии пробелов не дают квадратичного времени.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import random
import re
import time
import unittest
from unittest.mock import patch

from core.modules.player import rewrite, rewrite_assets

# Прежние выражения — образец: на коротких входах они быстры, и новое должно давать ровно то же
OLD_SPLIT = r"(<script\b[^>]*>.*?</script\s*>|<(?:link|iframe)\b[^>]*>)"
OLD_URL = r"url\(\s*(['\"]?)(.*?)\1\s*\)"
OLD_INTEGRITY = re.compile(r"""\s+integrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", re.I)
TAG_TOKENS = [" ", "  ", "\t", "\n", "\u00a0", "\u3000", "integrity", "INTEGRITY", "Integrity=", "=", " = ", '"', "'",
              "sha384-x", "a", ">", "<link", 'href="x"', ' integrity="a b"']
HTML_TOKENS = ["<script", "<SCRIPT", "<scripts", "<\u017fcript", "<script ", ">", "</script>", "</SCRIPT >", "</script",
               "</scripts>", "</script\n>", "<link", "<LINK ", "<iframe", "<iframex", "<head", "<HEAD>", "<header>",
               "a", " ", "\n", "'", '"', "<", "/", "src=", 'src="x"']
CSS_TOKENS = ["url(", "URL(", "uRl( ", "url(\u00a0", "'", '"', ")", " ", "\t", "\u2003", "a", "\n", "(", "rl(", "x)",
              '")', "')", '" )', "url(''", 'url("")']
BRIDGE = "<script>bridge</script>"


def samples(tokens, count=3000, seed=1129):
    """Случайные строки из токенов, одни и те же от прогона к прогону."""
    rng = random.Random(seed)
    return ["".join(rng.choice(tokens) for _ in range(rng.randint(0, 40))) for _ in range(count)]


def old_bridge(text):
    """Прежнее место моста."""
    if re.search(r"<head[^>]*>", text, re.I):
        return re.sub(r"(<head[^>]*>)", lambda m: m.group(1) + BRIDGE, text, count=1, flags=re.I)
    return BRIDGE + text


class SameAsBefore(unittest.TestCase):
    def test_page_chunks_are_those_of_the_old_split(self):
        unclosed = ["<script>a", "<script x", "<link x", "<iframe x", "<script>a</scriptx>", "<script>a<link b>",
                    "<link a><script>b", "<script>a" * 3 + "</script>"]
        for text in samples(HTML_TOKENS) + ["", "<script>a</script><link b><iframe c>"] + unclosed:
            self.assertEqual(rewrite._html_chunks(text), re.split(OLD_SPLIT, text, flags=re.I | re.S), repr(text))

    def test_the_bridge_lands_where_it_did(self):
        for text in samples(HTML_TOKENS, seed=2911) + ["<html><head lang=ru><body>", "<head", "x", "<head x" * 3,
                                                        "<head x" * 3 + ">", "<HEAD\n>"]:
            self.assertEqual(rewrite._with_bridge(text, BRIDGE), old_bridge(text), repr(text))

    def test_integrity_is_dropped_as_before(self):
        named = ['<link integrity="a">', "<script  integrity = 'b' src=x>", "<link\u00a0integrity=c>", "<link integrity>",
                 "<link" + " " * 50 + ">", "<link" + " " * 50 + "integrity=d>", " integrity=e integrity=f"]
        for text in samples(TAG_TOKENS, seed=31) + named:
            self.assertEqual(rewrite._INTEGRITY_ATTR_RE.sub("", text), OLD_INTEGRITY.sub("", text), repr(text))

    def test_css_urls_are_found_as_before(self):
        def mark(quote, value):
            """Метка находки: кавычка и значение."""
            return f"<{quote}|{value}>"

        unclosed = ['url("a) ' * 3, "url(x " * 3, 'url("x ' * 3, "url(a" + " " * 50 + "b)", 'url("a', "url(", "url(  )",
                    "url('a\")", "url(\"a' )"]
        for text in samples(CSS_TOKENS) + ['a{b:url( "x" )}', "url(a  b  )", 'url("a) ")'] + unclosed:
            self.assertEqual(rewrite_assets._sub_css_urls(text, mark),
                             re.sub(OLD_URL, lambda m: mark(m.group(1), m.group(2)), text, flags=re.I | re.S), repr(text))


class LinearTime(unittest.TestCase):
    # Входы подобраны так, что прежний разбор на каждом шёл бы ~40 с (замер: <script>x × 34 000 — 39,0 с; остальные —
    # по n² от замеров на 8000). Замер 30.11: новый — до 52 мс (<head x × 105 000); запас до 3 с ≥ 57×
    LIMIT = 3.0

    def fast(self, fn, text):
        """fn(text) укладывается в LIMIT секунд."""
        started = time.perf_counter()
        fn(text)
        self.assertLess(time.perf_counter() - started, self.LIMIT)

    def test_unclosed_tags_of_a_page(self):
        page = lambda text: rewrite._rewrite_html(text, "https://example.test/page")  # noqa: E731
        for unit, count, start in (("<script>x", 34_000, "<html><body>"), ("<link x", 80_000, "<html><body>"),
                                   ("<iframe x", 95_000, "<html><body>"), ("<head x", 105_000, "<html>")):
            with self.subTest(unit=unit):
                self.fast(page, start + unit * count)
        # Серия пробелов внутри одного тега: прежний \s+integrity на 90 000 — ~44 с (0,35 с на 8000, ×4 на ×2)
        for tag in ("<link" + " " * 90_000 + ">", "<script" + " " * 90_000 + "></script>"):
            with self.subTest(tag=tag[:7]):
                self.fast(page, "<html><body>" + tag)

    def test_the_closing_tag_is_looked_up_once_without_it(self):
        # Без запомненного ответа поиск </script> шёл бы заново на каждом <script: время ещё мало (поиск строки быстр),
        # а счёт вызовов виден сразу
        real, calls = rewrite._SCRIPT_CLOSE, []

        class Counted:
            """_SCRIPT_CLOSE со счётом вызовов search."""
            def search(self, *args):
                """Настоящий поиск, вызов записан."""
                calls.append(args[1:])
                return real.search(*args)

        with patch.object(rewrite, "_SCRIPT_CLOSE", Counted()):
            rewrite._html_chunks("<script>x" * 1000)
            unclosed = len(calls)
            rewrite._html_chunks("<script>a</script>" * 1000)
        self.assertEqual(unclosed, 1)
        self.assertEqual(len(calls) - unclosed, 1000)  # по одному на элемент: первому служит поиск с начала текста

    def test_css_urls_without_their_close(self):
        scan = lambda text: rewrite_assets._sub_css_urls(text, lambda quote, value: "")  # noqa: E731
        for text in ("a{b:url(x " * 22_000, 'a{b:url("x ' * 15_000, 'url("a) ' * 25_000, "a{b:url(a" + " " * 175_000 + "b)}"):
            with self.subTest(text=text[:12]):
                self.fast(scan, text)


if __name__ == "__main__":
    unittest.main()
