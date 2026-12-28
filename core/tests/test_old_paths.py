"""
Старые закладки личных разделов (core/modules/title_pages.py, OLD_PATHS): /favorites, /watching, /history,
/my/watching и /my/history — постоянный переход 301 на новые адреса, строка запроса — как есть. Новые адреса — оболочка
SPA, петли нет; API личных разделов не задеты; HEAD и «/» на конце — как у всех путей сайта.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from core import core as main
from core.modules import title_links, title_pages

EXPECTED = {"/favorites": "/my/favorites", "/watching": "/my/continue", "/history": "/my/continue",
            "/my/watching": "/my/continue", "/my/history": "/my/continue"}


class OldPaths(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        """Всё приложение: переходы стоят среди маршрутов оболочки, после API."""
        cls.client = TestClient(main.app)

    def test_each_old_path_moves_for_good_to_its_new_page(self):
        self.assertEqual(dict(title_pages.OLD_PATHS), EXPECTED)
        for old, new in EXPECTED.items():
            with self.subTest(old=old):
                r = self.client.get(old, follow_redirects=False)
                self.assertEqual((r.status_code, r.headers["location"]), (301, new))

    def test_the_query_goes_along_as_it_is(self):
        for query in ("x=1", "q=%D0%BD%D0%B0%D1%80%D1%83%D1%82%D0%BE&page=2", "a=1&a=2&empty="):
            with self.subTest(query=query):
                r = self.client.get(f"/history?{query}", follow_redirects=False)
                self.assertEqual(r.headers["location"], f"/my/continue?{query}")

    def test_no_loop_the_new_pages_are_the_shell(self):
        for new in set(EXPECTED.values()) | {"/my/settings", "/my/lists"}:
            with self.subTest(new=new):
                self.assertNotIn(new, EXPECTED)
                r = self.client.get(new, follow_redirects=False)
                self.assertEqual(r.status_code, 200)
                self.assertIn("text/html", r.headers["content-type"])

    def test_the_account_api_is_untouched(self):
        for path in ("/account/favorites", "/account/history"):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path, follow_redirects=False).status_code, 401)

    def test_head_and_a_trailing_slash_answer_like_every_other_page_path(self):
        for path in ("/favorites", "/top"):  # HEAD — тот же ответ, что на GET (core/modules/title_pages.py)
            with patch.object(title_links, "catalog_tiles", AsyncMock(return_value="")):  # без диска и базы
                get, head = (self.client.request(method, path, follow_redirects=False) for method in ("GET", "HEAD"))
            self.assertEqual((head.status_code, head.headers.get("location")),
                             (get.status_code, get.headers.get("location")), path)
        r = self.client.get("/favorites/", follow_redirects=False)
        self.assertEqual((r.status_code, r.headers["location"].rsplit("/", 1)[-1]), (307, "favorites"))


if __name__ == "__main__":
    unittest.main()
