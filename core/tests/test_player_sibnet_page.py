"""
Страница Sibnet в прокси плеера: адрес MP4 — ровно как прежние шаблоны, постер — разбором тегов <meta, и оба — за
один проход вперёд, без квадратичного времени на незакрытых строках и тегах.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import html
import random
import re
import time
import unittest

from core.modules.player import hosts

# Прежние шаблоны и прежний разбор — образец
OLD_SOURCE = (r"player\.src\(\s*\[\s*\{\s*src\s*:\s*['\"]([^'\"]+\.mp4[^'\"]*)['\"]",
              r"src\s*:\s*['\"]([^'\"]+\.mp4[^'\"]*)['\"]",
              r"['\"]src['\"]\s*:\s*['\"]([^'\"]+\.mp4[^'\"]*)['\"]")
OLD_POSTER = (r"poster\s*:\s*['\"]([^'\"]+)['\"]",
              r"<meta[^>]+property=['\"]og:image['\"][^>]+content=['\"]([^'\"]+)['\"]",
              r"<meta[^>]+content=['\"]([^'\"]+)['\"][^>]+property=['\"]og:image['\"]")
SOURCE_TOKENS = ["src", "SRC", "src:", "src :", " ", "\n", ":", "'", '"', ".mp4", ".MP4", "mp4", ".", "x", "/v/1",
                 "player.src([{src:", "player.src( [ { src : ", '"src":', "'src' : ", "?t=1"]


def old_first(patterns, text):
    """Прежний _match_first: первое совпадение из шаблонов (группа 1) без HTML-экранов; нет — пусто."""
    for pattern in patterns:
        match = re.search(pattern, text, flags=re.I | re.S)
        if match:
            return html.unescape(match.group(1)).strip()
    return ""


def meta(rng):
    """Настоящий по виду тег <meta> с og:image: порядок атрибутов, кавычки и регистр — случайные."""
    q = rng.choice("'\"")
    prop = f"{rng.choice(['property', 'PROPERTY', 'Property'])}={q}{rng.choice(['og:image', 'OG:IMAGE', 'og:Image'])}{q}"
    content = f"content={q}https://video.sibnet.ru/upload/cover/video_{rng.randint(1, 9999)}.jpg{q}"
    pair = [prop, content] if rng.random() < 0.5 else [content, prop]
    return f"<meta {pair[0]} {pair[1]}{rng.choice(['', ' /'])}>"


def page(rng):
    """Страница по виду: шум, чужие <meta> и не больше одного og:image, иногда poster: в скрипте."""
    parts = []
    for _ in range(rng.randint(0, 8)):
        parts.append(rng.choice(['<meta charset="utf-8">', '<meta name="description" content="Видео">',
                                 "<meta property='og:title' content='Серия 1'>", "<div class=a>текст</div>", "\n  ",
                                 "<script>var a = 1;</script>"]))
    if rng.random() < 0.8:
        parts.insert(rng.randint(0, len(parts)), meta(rng))
    if rng.random() < 0.2:
        parts.append("<script>player.poster({poster: '/upload/cover/p.jpg'})</script>")
    return "".join(parts)


class SameAsBefore(unittest.TestCase):
    def test_the_mp4_address_is_found_as_before(self):
        rng = random.Random(1129)
        texts = ["".join(rng.choice(SOURCE_TOKENS) for _ in range(rng.randint(0, 30))) for _ in range(3000)]
        named = ["src:'.mp4/a.mp4'", "src:'x.mp4'", "src:'.mp4'", '"src":"src":"/v/a.MP4"', "src:'a' src:'b.mp4'",
                 "player.src([{src: \"/v/1.mp4?t=1\"}])", "src:'a.mp4", "src:'" + ".mp4" * 5]
        for text in texts + named:
            self.assertEqual(hosts._sibnet_source(text), old_first(OLD_SOURCE, text), repr(text))

    def test_the_poster_of_a_real_looking_page_is_as_before(self):
        rng = random.Random(2911)
        named = ['<meta property="og:image" content="https://x.test/a.jpg">', "<meta content='/a.jpg' property='og:image'>",
                 '<META PROPERTY="OG:IMAGE" CONTENT="/a.jpg">', '<meta property="og:image" content="/a.jpg" />',
                 "<script>p({poster: '/p.jpg'})</script><meta property='og:image' content='/a.jpg'>", "<p>нет</p>"]
        for text in [page(rng) for _ in range(3000)] + named:
            self.assertEqual(hosts._sibnet_poster(text), old_first(OLD_POSTER, text), repr(text))

    def test_declared_differences_on_odd_markup(self):
        # Пробелы вокруг «=» и значение без кавычек прежние шаблоны не брали, разбор атрибутов берёт
        self.assertEqual(hosts._sibnet_poster('<meta property = "og:image" content = "/a.jpg">'), "/a.jpg")
        self.assertEqual(hosts._sibnet_poster("<meta property=og:image content=/a.jpg>"), "/a.jpg")
        # Из двух og:image — первый по документу (прежний шаблон 2 сначала искал «property раньше content» везде)
        two = "<meta content='/1.jpg' property='og:image'><meta property='og:image' content='/2.jpg'>"
        self.assertEqual((hosts._sibnet_poster(two), old_first(OLD_POSTER, two)), ("/1.jpg", "/2.jpg"))
        # Имя атрибута — целиком: прежние [^>]+property= и [^>]+content= ловили и хвост чужого имени
        # Атрибут сразу за кавычкой, без пробела, разбирается; прежним нужен был хоть один знак между атрибутами
        cases = {  # разметка: (новый, прежний)
            '<meta data-property="og:image" content="/a.jpg">': ("", "/a.jpg"),
            '<meta property="og:image" data-content="/b.jpg">': ("", "/b.jpg"),
            '<meta property="og:image" content="/a.jpg" data-content="/b.jpg">': ("/a.jpg", "/b.jpg"),
            '<meta property="og:image"content="/a.jpg">': ("/a.jpg", ""),
            '<meta content="/a.jpg"property="og:image">': ("/a.jpg", ""),
        }
        for text, expected in cases.items():
            self.assertEqual((hosts._sibnet_poster(text), old_first(OLD_POSTER, text)), expected, text)


class LinearTime(unittest.TestCase):
    # Прежние шаблоны шли бы на этих входах ~40 с (по n² от замеров на 4000: 0,42, 0,32 и 0,77 с); новый разбор — сотые
    # доли секунды, в 50 раз и больше ниже предела в 3 с. Злые теги для самого выражения атрибутов — того же размера
    # Замер 30.11: код ≤ 24 мс (худший вход — «thousands of attributes»); запас до 3 с ≥ 125×
    LIMIT = 3.0

    def fast(self, fn, text):
        """fn(text) укладывается в LIMIT секунд."""
        started = time.perf_counter()
        fn(text)
        self.assertLess(time.perf_counter() - started, self.LIMIT)

    def test_mp4_in_an_unclosed_string(self):
        for start in ("src:'", "player.src([{src:'", '"src":"'):
            with self.subTest(start=start):
                self.fast(hosts._sibnet_source, start + ".mp4" * 39_000)

    def test_bad_meta_tags(self):
        cases = {"<meta without >": "<meta x" * 45_000,
                 "og:image many times in one tag": '<meta ' + 'property="og:image" ' * 29_000 + ">",
                 "spaces around = and between": "<meta" + " " * 150_000 + "property" + " " * 150_000 + "=" + " " * 150_000 + ">",
                 "thousands of attributes": "<meta" + ' a="b"' * 60_000 + ">",
                 "unclosed quote in a value": '<meta content="' + "a" * 400_000 + ">"}
        for name, text in cases.items():
            with self.subTest(case=name):
                self.fast(hosts._sibnet_poster, text)


if __name__ == "__main__":
    unittest.main()
