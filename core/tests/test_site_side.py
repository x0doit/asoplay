"""
Колонка справа на страницах сайта (core/modules/site_side.py): на каждой странице сетка с текстом, рисунком, карточкой
и оглавлением; оглавление ведёт на заголовки текста этой страницы (у каждого h2 есть id, id не повторяются) и на
другие страницы сайта; кнопки карточек — на свои адреса, почта на /copyright — в карточке, крупно и письмом;
картинки — с версией в адресе, файлы на месте и с размерами из таблиц, рисунок без отложенной загрузки, экраны (только
на /about) — с ней; в именах новых классов нет слов, по которым блокировщики рекламы прячут блоки. Без сети и базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import re
import struct
import unittest
from pathlib import Path
from unittest.mock import patch

from core.classes import accounts
from core.config import animesocial
from core.modules import site_pages, site_side

ROOT = Path(__file__).resolve().parents[2]
THEME = ROOT / "design" / "EDDAS"
CSS = THEME / "css" / "base" / "04-site-side.css"
BLOCKED = re.compile(r"social|share|ads|banner", re.I)  # такие блоки AdGuard и другие блокировщики прячут
_URL = re.compile(r'/design/EDDAS/(img/pages/[a-z0-9-]+\.(?:webp|png|jpg))(\?v=[0-9a-f]+)?')


def _size(path: Path) -> tuple[int, int]:
    """Ширина и высота картинки по заголовку: PNG, WebP (VP8, VP8L, VP8X) или JPEG."""
    data = path.read_bytes()
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", data[16:24])
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        chunk = data[12:16]
        if chunk == b"VP8X":
            return 1 + int.from_bytes(data[24:27], "little"), 1 + int.from_bytes(data[27:30], "little")
        if chunk == b"VP8L":
            bits = int.from_bytes(data[21:25], "little")
            return 1 + (bits & 0x3FFF), 1 + ((bits >> 14) & 0x3FFF)
        if chunk == b"VP8 ":
            return int.from_bytes(data[26:28], "little") & 0x3FFF, int.from_bytes(data[28:30], "little") & 0x3FFF
    if data[:2] == b"\xff\xd8":
        i = 2
        while i < len(data) - 9:
            marker, length = data[i + 1], int.from_bytes(data[i + 2:i + 4], "big")
            if marker in (0xC0, 0xC1, 0xC2):
                return int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big")
            i += 2 + length
    raise ValueError(f"unknown image {path}")


class SiteSide(unittest.TestCase):
    def setUp(self):
        """Сеть не отвечает: карточки команды — запасным видом, ни один тест не ходит в неё."""
        patcher = patch.object(accounts, "by_id", side_effect=accounts.Unavailable("/users"))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.pages = {kind: site_pages.outlet(kind) for kind in site_pages.PAGES}

    def _part(self, kind: str, cls: str) -> str:
        """Панель сетки с классом cls страницы kind: от её начала до начала следующей панели или до конца."""
        page = self.pages[kind]
        starts = [(found.start(), found.group(1)) for found in re.finditer(r'<(?:div|nav) class="ed-panel ([a-z_-]+)"', page)]
        ends = [start for start, _ in starts[1:]] + [len(page)]
        parts = [page[start:end] for (start, name), end in zip(starts, ends) if name == cls]
        self.assertEqual(len(parts), 1, f"{kind}: {cls}")
        return parts[0]

    def test_every_page_has_the_text_and_the_side_column(self):
        for kind, page in self.pages.items():
            with self.subTest(kind=kind):
                grid = page.split('<div class="site-page__grid">', 1)[1]
                order = [cls for cls in re.findall(r'class="ed-panel ([a-z_-]+)', grid)]
                self.assertEqual(order, ["site-art", "site-page__text", "site-card", "site-toc"])
                self.assertIn('<nav class="ed-panel site-toc" aria-label="Оглавление">', page)

    def test_the_table_of_contents_leads_to_the_headings_of_its_page_and_to_the_other_pages(self):
        for kind in self.pages:
            with self.subTest(kind=kind):
                text, toc = self._part(kind, "site-page__text"), self._part(kind, "site-toc")
                heads = re.findall(r'<h2 id="([a-z-]+)">', text)
                self.assertEqual(len(heads), text.count("<h2"))  # у каждого заголовка есть id
                self.assertEqual(len(heads), len(set(heads)))
                self.assertGreater(len(heads), 1)
                self.assertEqual(re.findall(r'<a href="#([^"]+)">', toc), heads)
                others = re.findall(r'<a href="/([a-z]+)">', toc)
                self.assertEqual(others, [other for other in site_pages.PAGES if other != kind])

    def test_the_card_buttons_lead_where_the_owner_chose(self):
        expected = {
            "about": ["/catalog", "/top"],
            "rules": [animesocial.path_for("rules"), animesocial.path_for("terms")],
            "privacy": ["/my/settings/privacy", animesocial.path_for("privacy")],
            "copyright": [f"mailto:{animesocial.get_config()['abuse_email']}"],
        }
        for kind, hrefs in expected.items():
            with self.subTest(kind=kind):
                card = self._part(kind, "site-card")
                self.assertEqual(re.findall(r'<a class="ed-btn[^"]*" href="([^"]+)"', card), hrefs)
                self.assertNotIn("{{", card)

    def test_the_abuse_address_stands_in_the_copyright_card(self):
        email = animesocial.get_config()["abuse_email"]
        card = self._part("copyright", "site-card")
        self.assertIn(f'<a class="site-card__mail" href="mailto:{email}">{email}</a>', card)
        self.assertIn(f'href="mailto:{email}">Написать письмо</a>', card)
        for kind in ("about", "rules", "privacy"):
            self.assertNotIn("mailto:", self._part(kind, "site-card"))

    def test_pictures_have_versions_files_and_the_sizes_of_the_tables(self):
        for kind, page in self.pages.items():
            with self.subTest(kind=kind):
                found = _URL.findall(page)
                self.assertTrue(found)
                for rel, version in found:
                    self.assertTrue(version, rel)
                    self.assertTrue((THEME / rel).is_file(), rel)
        pages = THEME / "img" / "pages"
        for kind, (width, height) in site_side.ART.items():
            with self.subTest(art=kind):
                self.assertEqual(_size(pages / f"{kind}-1x.webp"), (width, height))
                two_w, two_h = _size(pages / f"{kind}-2x.webp")
                self.assertLessEqual(max(abs(two_w - 2 * width), abs(two_h - 2 * height)), 1)
                png_w, png_h = _size(pages / f"{kind}.png")
                self.assertAlmostEqual(png_w / png_h, width / height, delta=0.01)
        for name, _ in site_side.SCREENS:
            with self.subTest(screen=name):
                for width in site_side.SCREEN_WIDTHS:
                    self.assertEqual(_size(pages / f"screen-{name}-{width}.webp"), (width, width * 10 // 16))
                self.assertEqual(_size(pages / f"screen-{name}.jpg"), (1280, 800))

    def test_the_page_picture_loads_at_once_and_the_screens_wait_and_live_on_about_only(self):
        for kind in self.pages:
            with self.subTest(kind=kind):
                art = self._part(kind, "site-art")
                self.assertNotIn("loading=", art)
                self.assertRegex(art, r'<img src="[^"]+" width="\d+" height="\d+" alt=""')
                self.assertEqual(self.pages[kind].count('<button type="button" class="site-shot'), 3 if kind == "about" else 0)
        shots = re.findall(r'<button type="button" class="site-shot[^"]*" data-full="([^"]+)">.*?<img ([^>]+)>',
                           self.pages["about"], re.S)
        self.assertEqual(len(shots), 3)
        for full, img in shots:
            self.assertRegex(full, r"-1280\.webp\?v=[0-9a-f]+$")
            self.assertIn('loading="lazy"', img)

    def test_new_class_names_avoid_the_words_ad_blockers_hide(self):
        names = set(re.findall(r"\.([a-z][a-z0-9_-]*)", CSS.read_text(encoding="utf-8")))
        for page in self.pages.values():
            for found in re.findall(r'class="([^"]+)"', page):
                names.update(found.split())
        self.assertTrue({"site-toc", "site-card", "site-shot"} <= names)
        self.assertEqual(sorted(name for name in names if BLOCKED.search(name)), [])


if __name__ == "__main__":
    unittest.main()
