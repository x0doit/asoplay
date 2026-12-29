"""
Страницы сайта (core/modules/site_pages.py): /about, /rules, /privacy, /copyright прямым адресом — 200 и текст в
разметке, свои title и canonical, HEAD — тот же ответ; подвал оболочки — ссылки на них и «© x0doit»; страницы сети —
из paths animesocial.json; почта на /copyright — mailto из abuse_email там же, без ключа — адрес по умолчанию, ссылки
на «Контакты» сети там нет; карточка команды — человек только по id, имя из team.json, из сети только аватар https,
запасной вид (буква и ссылка по id) без человека, при сбое сети, бане и не https; всё экранировано. В текстах и title
нет длинного тире, названий видеопровайдеров и «сторонних источников», подстановки все заполнены. Адреса страниц у
роутера SPA (js/app/site-page.js) — те же. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from core import core as main
from core.classes import accounts
from core.config import animesocial
from core.config.config import SITE_NAME, SITE_URL
from core.modules import site_pages

ROOT = Path(__file__).resolve().parents[2]
SITE_PAGE_JS = ROOT / "design" / "EDDAS" / "js" / "app" / "site-page.js"
OWNER = 1
FORBIDDEN = re.compile(r"kodik|\bvk\b|вконтакте|cvh|alloha|aksor|сторонн|—|–", re.I)


def _person(avatar="https://as.test/uploads/accounts/1/photo/100_a.jpg", **extra):
    """Ответ accounts.by_id: человек открытого профиля."""
    return {"id": OWNER, "name": "Чужое Имя", "avatar": avatar, "deactivated": None, "deleted": False, **extra}


class SitePages(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        """Всё приложение: страницы стоят среди маршрутов оболочки, после API."""
        cls.client = TestClient(main.app)

    def setUp(self):
        """Сеть по умолчанию не отвечает: ни один тест не ходит в неё."""
        patcher = patch.object(accounts, "by_id", side_effect=accounts.Unavailable("/users"))
        self.by_id = patcher.start()
        self.addCleanup(patcher.stop)

    def _team(self, members):
        """team.json с записями members на время теста."""
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name) / "team.json"
        path.write_text(json.dumps({"members": members}, ensure_ascii=False), encoding="utf-8")
        patcher = patch.object(site_pages, "TEAM_JSON", path)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_each_page_answers_200_with_its_text_in_the_markup(self):
        for kind, (title, _) in site_pages.PAGES.items():
            with self.subTest(kind=kind):
                r = self.client.get(f"/{kind}", follow_redirects=False)
                self.assertEqual(r.status_code, 200)
                self.assertIn("text/html", r.headers["content-type"])
                self.assertEqual(r.headers["cache-control"], "no-cache")
                self.assertIn(f'<article class="page-stack site-page" data-ssr="page:{kind}">', r.text)
                self.assertIn(f'<h1 class="page-head__title">{title}</h1>', r.text)
                self.assertIn(f"<title>{title} | {SITE_NAME}</title>", r.text)
                self.assertIn(f'<link rel="canonical" href="{SITE_URL}/{kind}">', r.text)
                self.assertNotIn("{{", r.text)
                self.assertNotIn("<!-- Текст страницы", r.text)
                head = self.client.head(f"/{kind}")
                self.assertEqual((head.status_code, head.text), (200, ""))

    def test_the_footer_links_every_page_and_names_x0doit(self):
        footer = re.search(r'<footer class="app-footer">(.*?)</footer>', self.client.get("/about").text, re.S).group(1)
        self.assertEqual(re.findall(r'<a href="(/[a-z]+)">', footer), [f"/{kind}" for kind in site_pages.PAGES])
        self.assertIn("<p>&copy; x0doit</p>", footer)
        self.assertNotIn("Чепела", footer)

    def test_the_network_pages_come_from_animesocial_json(self):
        rules, privacy = (site_pages.outlet(kind) for kind in ("rules", "privacy"))
        for key, text in (("rules", rules), ("terms", rules), ("privacy", privacy), ("contacts", privacy)):
            with self.subTest(key=key):
                self.assertTrue(animesocial.get_config()["paths"][key].startswith("/"))
                self.assertIn(f'href="{animesocial.path_for(key)}"', text)

    def test_the_network_pages_keep_their_paths_without_the_keys_in_the_file(self):
        """На проде animesocial.json — файл владельца без этих ключей: ссылки всё равно на страницы, не на «/»."""
        animesocial.get_config.cache_clear()
        self.addCleanup(animesocial.get_config.cache_clear)
        raw = {"site_url": "https://as.test", "paths": {"home": "/"}}
        with patch.object(animesocial, "_load_raw", return_value=raw):
            for key in ("privacy", "rules", "terms", "contacts"):
                self.assertEqual(animesocial.path_for(key), animesocial.absolute("/" + key))

    def test_the_copyright_page_gives_the_abuse_address_from_the_file_or_the_default(self):
        """На проде animesocial.json — файл владельца без abuse_email: адрес по умолчанию, не пустая ссылка."""
        animesocial.get_config.cache_clear()
        self.addCleanup(animesocial.get_config.cache_clear)
        self.assertEqual(animesocial.ABUSE_EMAIL, "abuse@animesocial.online")
        cases = {" legal@as.test ": "legal@as.test", None: animesocial.ABUSE_EMAIL, "": animesocial.ABUSE_EMAIL,
                 '<b>"x': "&lt;b&gt;&quot;x"}
        for value, shown in cases.items():
            raw = {"site_url": "https://as.test", **({} if value is None else {"abuse_email": value})}
            with self.subTest(value=value), patch.object(animesocial, "_load_raw", return_value=raw):
                animesocial.get_config.cache_clear()
                text = site_pages.outlet("copyright")
                self.assertIn(f'<a href="mailto:{shown}">{shown}</a>', text)
                self.assertNotIn("/contacts", text)
                self.assertNotIn("Контакты", text)

    def test_texts_and_titles_have_no_dash_no_provider_and_no_empty_slot(self):
        for kind, (title, description) in site_pages.PAGES.items():
            with self.subTest(kind=kind):
                text = site_pages.outlet(kind)
                for part in (text, title, description):
                    self.assertIsNone(FORBIDDEN.search(re.sub(r"<[^>]+>", " ", part)), part[:80])
                self.assertNotIn("{{", text)

    def test_the_card_takes_the_person_by_id_and_only_the_avatar_from_the_network(self):
        self.by_id.side_effect = None
        self.by_id.return_value = _person()
        card = site_pages.team_html()
        self.by_id.assert_called_once_with(OWNER)
        self.assertNotIn("resolve_handle", Path(site_pages.__file__).read_text(encoding="utf-8"))  # alias не спрашивают
        self.assertIn('<img src="https://as.test/uploads/accounts/1/photo/100_a.jpg" alt=""', card)
        self.assertIn(f'href="{animesocial.profile_url(OWNER)}"', card)
        self.assertIn('<span class="team__name">x0doit</span>', card)
        self.assertIn("Руководитель отдела", card)
        self.assertIn("Владелец / Fullstack-разработчик", card)
        self.assertNotIn("Чужое Имя", card)

    def test_the_fallback_keeps_the_letter_and_the_profile_link(self):
        cases = {"network down": accounts.Unavailable("/users"), "unknown id": None,
                 "banned": _person(deactivated="banned"), "deleted": _person(deleted=True),
                 "not https": _person(avatar="http://as.test/a.jpg"), "no avatar": _person(avatar="")}
        for case, answer in cases.items():
            with self.subTest(case=case):
                self.by_id.side_effect = answer if isinstance(answer, Exception) else None
                self.by_id.return_value = answer
                card = site_pages.team_html()
                self.assertNotIn("<img", card)
                self.assertIn('<span class="ed-ava__initials" aria-hidden="true">X</span>', card)
                self.assertIn(f'href="{animesocial.profile_url(OWNER)}"', card)
                self.assertIn('<span class="team__name">x0doit</span>', card)

    def test_names_captions_and_the_avatar_are_escaped(self):
        self._team([{"id": OWNER, "name": '<b>x0"doit', "role": "<i>Роль</i>", "title": "A & B"}])
        self.by_id.side_effect = None
        self.by_id.return_value = _person(avatar='https://as.test/a.jpg" onerror="alert(1)')
        card = site_pages.team_html()
        self.assertIn('<span class="team__name">&lt;b&gt;x0&quot;doit</span>', card)
        self.assertIn('<span class="ed-ava__initials" aria-hidden="true">&lt;</span>', card)
        self.assertIn("&lt;i&gt;Роль&lt;/i&gt;", card)
        self.assertIn("A &amp; B", card)
        self.assertIn('src="https://as.test/a.jpg&quot; onerror=&quot;alert(1)"', card)
        self.assertNotIn("<b>", card)

    def test_a_broken_team_file_or_member_leaves_no_card(self):
        self._team([{"id": "1", "name": "x"}, {"id": OWNER, "name": " "}, "x0doit"])
        self.assertEqual(site_pages.team_html(), "")
        self.by_id.assert_not_called()
        with patch.object(site_pages, "TEAM_JSON", Path(tempfile.gettempdir()) / "no-such-team.json"), \
                self.assertLogs("asoplay.site_pages", "ERROR"):
            self.assertEqual(site_pages.team_html(), "")
        self.assertIn('<h1 class="page-head__title">О сайте</h1>', site_pages.outlet("about"))

    def test_the_spa_router_knows_the_same_pages(self):
        found = re.search(r"SITE_PATH = /\^\\/\(([a-z|]+)\)\$/", SITE_PAGE_JS.read_text(encoding="utf-8"))
        self.assertEqual(found.group(1).split("|"), list(site_pages.PAGES))


if __name__ == "__main__":
    unittest.main()
