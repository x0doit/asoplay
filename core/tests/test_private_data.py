"""
Закрытое не выходит наружу: открытый профиль — без почты и логина, даже если соцсеть их прислала (запасное имя —
handle); ошибки базы — только в журнал, а наружу 503 без подробностей; соцсеть не ответила — профиль 503 без текста
сбоя; /health — без текста сбоя; страница тайтла при недоступном каталоге — оболочка без текста. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import json
import unittest
from unittest.mock import Mock, patch

from fastapi import HTTPException

from core.api.sections import profile as profile_routes
from core.classes import accounts, as_api, as_health, db
from core.modules import profile_pages, title_cache, title_pages
from core.tests.as_events.lib import FakeConn

SECRET = "Access denied for user 'secret_db_user'@'localhost' (using password: YES)"
HIDDEN = {"hide_lists": True, "hide_activity": True}
# Соцсеть по ошибке прислала лишнее: почта и логин в открытый профиль не идут всё равно
LEAKY = {"id": 7, "first_name": "", "last_name": "", "alias": None, "avatar": None, "deactivated": None,
         "email": "sakura@example.com", "login": "sakura_login", "username": "sakura_login"}


class Conn(FakeConn):
    def close(self):
        pass


class Social(unittest.TestCase):
    """Соцсеть подменена: /resolve и /users/{id} отвечают из answers, память профилей пуста."""
    def setUp(self):
        self.answers = {"/users/7": dict(LEAKY)}
        self.asked = []

        def call(method, path, **kw):
            self.asked.append(path)
            if path not in self.answers:
                raise as_api.ASApiError(404, "not_found")
            answer = self.answers[path]
            if isinstance(answer, Exception):
                raise answer
            return answer
        for item in (patch.object(as_api, "call", side_effect=call), patch.object(accounts, "_people", accounts.OrderedDict()),
                     patch.object(accounts, "_ids", accounts.OrderedDict()), patch.object(accounts, "_retry", {}),
                     patch.object(as_health, "_down_until", [0.0])):
            item.start()
            self.addCleanup(item.stop)


class PublicProfile(Social):
    def test_neither_email_nor_login_is_kept_and_an_empty_name_becomes_the_handle(self):
        user = accounts.resolve_handle("profile7")
        self.assertEqual((user["name"], user["handle"], user["alias"]), ("profile7", "profile7", None))
        self.assertFalse({"email", "login", "username"} & set(user))
        self.assertNotIn("sakura", json.dumps(user))

    def test_an_alias_is_the_fallback_name_and_the_address_of_the_profile(self):
        self.answers["/resolve?alias=sakura"] = {"type": "user", "id": 7}
        self.answers["/users/7"] = dict(LEAKY, alias="sakura")
        user = accounts.resolve_handle("@sakura")
        self.assertEqual((user["name"], user["handle"], user["profile_path"]), ("sakura", "sakura", "/@sakura"))

    def test_a_community_address_or_a_bad_one_is_not_a_person(self):
        self.answers["/resolve?alias=group10"] = {"type": "group", "id": 10}
        self.assertIsNone(accounts.resolve_handle("group10"))
        self.assertIsNone(accounts.resolve_handle("../etc/passwd"))
        self.assertEqual(self.asked, ["/resolve?alias=group10"])  # кривой адрес в соцсеть не идёт

    def test_a_name_cannot_close_the_json_ld_script_or_break_the_head(self):
        slash = chr(92)  # обратная косая черта
        evil = "</script><script>alert(1)</script> " + slash + "1"
        self.answers["/users/7"] = dict(LEAKY, first_name=evil)
        with patch.object(profile_pages, "read_privacy", return_value={"hide_lists": False, "hide_activity": False}), \
                patch.object(profile_pages.lists_public, "counts_for", return_value={}):
            page = profile_pages.profile_page("profile7").body.decode()
        self.assertNotIn("<script>alert(1)", page)  # ни в JSON-LD, ни в заголовках, ни в noscript
        self.assertIn(f"{slash}u003c/script{slash}u003e{slash}u003cscript{slash}u003ealert(1)", page)
        self.assertIn(slash + "1 — ", page)  # обратная косая черта с цифрой — просто текст в <title>

    def test_the_summary_and_the_page_show_the_handle_and_no_email(self):
        with patch.object(profile_routes, "read_privacy", return_value=HIDDEN),                 patch.object(profile_pages, "read_privacy", return_value=HIDDEN):
            summary = profile_routes.profile_summary("profile7", days=30, viewer=None)
            page = profile_pages.profile_page("profile7").body.decode()
        self.assertEqual(summary["user"]["name"], "profile7")
        self.assertIn("<h1>profile7</h1>", page)
        self.assertNotIn("@example", json.dumps(summary) + page)
        self.assertNotIn("sakura_login", json.dumps(summary) + page)


class SocialDown(Social):
    def test_without_an_answer_the_profile_is_503_with_no_reason_and_the_page_is_not_indexed(self):
        self.answers["/users/7"] = as_api.ASApiError(503, "unavailable", SECRET)
        with self.assertLogs("asoplay.profile", "WARNING"), self.assertRaises(HTTPException) as error:
            profile_routes.profile_lists("profile7", status="watching", viewer=None)
        self.assertEqual((error.exception.status_code, error.exception.detail), (503, "social_unavailable"))
        page = profile_pages.profile_page("profile7")  # окно после сбоя: в соцсеть не ходит, сразу 503
        self.assertEqual(page.status_code, 503)
        self.assertIn('content="noindex, follow"', page.body.decode())
        self.assertNotIn("secret_db_user", page.body.decode())

    def test_with_an_earlier_answer_the_profile_stays_up(self):
        first = accounts.resolve_handle("profile7")
        self.answers["/users/7"] = as_api.ASApiError(503, "unavailable")
        with patch.object(accounts.time, "monotonic", return_value=accounts.time.monotonic() + accounts.TTL + 1),                 self.assertLogs("asoplay.profile", "WARNING"):
            self.assertEqual(accounts.resolve_handle("profile7"), first)


class DatabaseErrors(unittest.TestCase):
    def setUp(self):
        def refuse(**_):
            raise RuntimeError(SECRET)
        fake = type("FakePyMySQL", (), {"connect": staticmethod(refuse)})
        for p in (patch.object(db, "_pymysql", fake),
                  patch.object(db, "db_config", return_value={"host": "h", "user": "secret_db_user", "password": "x",
                                                               "database": "d", "port": 3306})):
            p.start()
            self.addCleanup(p.stop)

    def test_a_failed_connect_says_only_unavailable_and_logs_the_reason(self):
        with self.assertLogs("asoplay.db", "WARNING") as logs, self.assertRaises(HTTPException) as error:
            with db.connect():
                pass
        self.assertEqual((error.exception.status_code, error.exception.detail), (503, "database unavailable"))
        self.assertTrue(any("secret_db_user" in line for line in logs.output))

    def test_health_hides_the_reason_of_a_failed_connect_and_of_a_failed_query(self):
        with self.assertLogs("asoplay.db", "WARNING"):
            self.assertEqual(db.health(), {"ok": False, "error": "unavailable"})

        def broken(sql, params):
            raise RuntimeError(SECRET)
        with patch.object(db._pymysql, "connect", staticmethod(lambda **_: Conn(broken))), \
                self.assertLogs("asoplay.db", "WARNING") as logs:
            self.assertEqual(db.health(), {"ok": False, "error": "unavailable"})
        self.assertTrue(any("secret_db_user" in line for line in logs.output))


class TitlePage(unittest.IsolatedAsyncioTestCase):
    async def test_an_unreachable_catalog_or_database_gives_the_shell_without_the_reason(self):
        for cached, fetched in ((None, HTTPException(503, SECRET)), (HTTPException(503, SECRET), None)):
            with self.subTest(database_down=fetched is None), \
                    patch.object(title_cache, "load_cached", side_effect=[cached] if cached is None else cached), \
                    patch.object(title_cache, "fetch_and_store", side_effect=fetched), \
                    patch.object(title_pages.site_settings, "hidden", return_value=False):
                page = await title_pages.canonical_title("1535", Mock(headers={}))  # 503 — раньше перехода; UA нет
                self.assertEqual((page.status_code, page.headers["X-Robots-Tag"]), (503, "noindex"))
                self.assertNotIn("secret_db_user", page.body.decode())


if __name__ == "__main__":
    unittest.main()
