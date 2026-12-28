"""
Открытый профиль: при «Скрыть мои списки» действия со списками не видны постороннему ни в ленте, ни в графике
активности; страница, заблокированная или удалённая в соцсети, — 404; удалённая самим человеком — только он сам и
«Профиль удалён пользователем», списки и активность — 403; ответы соцсети помнятся TTL секунд, «нет» — тоже, а сброс
(бан, переименование) отправляет следующий вопрос в соцсеть. Без базы и без соцсети: ответы подменены.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from core.api.sections import profile
from core.classes import accounts, as_api, as_health
from core.functions import activity_feed
from core.functions.activity import LIST_KINDS
from core.modules import profile_pages
from core.tests.as_events.lib import FakeConn

TARGET = {"id": 7, "handle": "naruto", "profile_path": "/@naruto", "name": "Наруто", "avatar": "", "avatar_small": ""}
OPEN = {"hide_lists": False, "hide_activity": False, "hide_presence": False, "show_watching": False}
LISTS_HIDDEN = {**OPEN, "hide_lists": True}


class HiddenListsTests(unittest.TestCase):
    def without_seen(self, privacy, viewer):
        """Что профиль просит не показывать в графике и ленте: сводка, график и лента по очереди."""
        seen = []
        with patch.object(profile, "resolve_handle", return_value=TARGET), \
\
                patch.object(profile, "read_privacy", return_value=privacy), \
                patch.object(profile.lists_public, "counts_for", return_value={}), \
                patch.object(profile, "graph_for_user_public", side_effect=lambda uid, days, without: seen.append(without)), \
                patch.object(profile, "fetch_recent_paged", side_effect=lambda uid, **kw: seen.append(kw["without"])):
            profile.profile_summary("naruto", days=30, viewer=viewer)
            profile.profile_activity("naruto", days=30, viewer=viewer)
            profile.profile_activity_recent("naruto", offset=0, limit=10, group="all", date=None, viewer=viewer)
        return seen

    def test_a_stranger_sees_no_list_actions_when_lists_are_hidden(self):
        self.assertEqual(self.without_seen(LISTS_HIDDEN, None), [LIST_KINDS] * 3)
        self.assertEqual(self.without_seen(LISTS_HIDDEN, {"id": 8}), [LIST_KINDS] * 3)

    def test_the_owner_and_open_lists_hide_nothing(self):
        self.assertEqual(self.without_seen(LISTS_HIDDEN, {"id": 7}), [frozenset()] * 3)
        self.assertEqual(self.without_seen(OPEN, None), [frozenset()] * 3)

    def test_list_kinds_are_list_and_favourite_actions_but_not_watching_or_ratings(self):
        self.assertEqual(LIST_KINDS, {"list_add", "list_move", "list_remove", "favorite", "unfavorite", "complete"})

    def test_the_graph_and_the_feed_leave_hidden_kinds_out_of_every_query(self):
        conn = FakeConn(lambda sql, params: ([], 0))
        with patch.object(activity_feed, "connect", return_value=conn):
            activity_feed.graph_for_user(7, days=30, without=LIST_KINDS)
            activity_feed.fetch_recent_paged(7, offset=0, limit=10, group=None, without=LIST_KINDS)
        queries = [(sql, params) for sql, params in conn.sql if "FROM aviev_activity" in sql]
        self.assertEqual(len(queries), 4)  # день, вид, лента в графике, лента страницей
        for sql, params in queries:
            self.assertIn(f"a.kind NOT IN ({','.join(['%s'] * 6)})", sql)
            self.assertTrue(set(LIST_KINDS) <= set(params))

        plain = FakeConn(lambda sql, params: ([], 0))
        with patch.object(activity_feed, "connect", return_value=plain):
            activity_feed.graph_for_user(7, days=30)
        self.assertFalse(any("a.kind NOT IN (%s" in sql for sql, _ in plain.sql))


class ClosedPageTests(unittest.TestCase):
    def setUp(self):
        for item in (patch.object(accounts, "_people", accounts.OrderedDict()),
                     patch.object(accounts, "_ids", accounts.OrderedDict()), patch.object(accounts, "_retry", {}),
                     patch.object(as_health, "_down_until", [0.0])):
            item.start()
            self.addCleanup(item.stop)

    def answer(self, state, **extra):
        return patch.object(as_api, "call", return_value={"id": 7, "alias": "naruto", "first_name": "Наруто",
                                                          "deactivated": state, **extra})

    def test_a_banned_or_deleted_page_has_no_open_profile(self):
        for state in ("banned", "deleted"):
            accounts._people.clear()
            with self.answer(state):
                with self.assertRaises(HTTPException) as caught:
                    profile.profile_lists("profile7", status="watching", viewer=None)
                self.assertEqual(caught.exception.status_code, 404)
                self.assertEqual(profile_pages.profile_page("profile7").status_code, 404)

    def test_a_page_its_owner_deleted_shows_only_the_person_and_hides_lists_and_activity(self):
        routes = (lambda: profile.profile_lists("profile7", status="watching", viewer={"id": 8}),
                  lambda: profile.profile_activity("profile7", days=30, viewer=None),
                  lambda: profile.profile_activity_recent("profile7", offset=0, limit=10, group="all", date=None,
                                                          viewer={"id": 8}))
        with self.answer(None, deleted=True), patch.object(profile, "read_privacy", side_effect=AssertionError("db")):
            guest = profile.profile_summary("profile7", days=30, viewer=None)
            friend = profile.profile_summary("profile7", days=30, viewer={"id": 8})
            for route in routes:
                with self.assertRaises(HTTPException) as caught:
                    route()
                self.assertEqual((caught.exception.status_code, caught.exception.detail), (403, "user_deleted"))
            page = profile_pages.profile_page("profile7")
        self.assertEqual((set(guest), guest["deleted"], guest["user"]["name"]), ({"user", "deleted"}, True, "Наруто"))
        self.assertIsNone(guest["user"]["avatar"])  # фото — только вошедшим, как у соцсети
        self.assertTrue(friend["user"]["avatar"])
        body = page.body.decode("utf-8")
        self.assertEqual(page.status_code, 200)
        self.assertIn("<p>Профиль удалён пользователем</p>", body)
        self.assertIn("noindex, follow", body)
        self.assertNotIn("ProfilePage", body)

    def test_an_open_page_and_a_missing_one_are_asked_once_while_the_answer_is_fresh(self):
        with self.answer(None) as call:
            self.assertEqual(accounts.resolve_handle("profile7")["handle"], "naruto")
            self.assertEqual(accounts.resolve_handle("profile7")["deactivated"], None)
        call.assert_called_once_with("GET", "/users/7", timeout=as_api.FAST)
        with patch.object(as_api, "call", side_effect=as_api.ASApiError(404, "not_found")) as missing:
            self.assertIsNone(accounts.resolve_handle("nobody"))
            self.assertIsNone(accounts.resolve_handle("nobody"))  # перебор адресов не идёт в соцсеть каждый раз
        missing.assert_called_once_with("GET", "/resolve?alias=nobody", timeout=as_api.FAST)

    def test_memory_has_a_limit_dropping_expired_answers_first_then_the_oldest(self):
        def ask(user_id, at):
            with patch.object(accounts.time, "monotonic", return_value=at):
                accounts.by_id(user_id)

        with self.answer(None), patch.object(accounts, "CACHE_MAX", 3):
            for uid in (1, 2, 3):
                ask(uid, 0.0)
            ask(4, 10.0)  # никто не просрочен — уходит самый давний
            self.assertEqual(list(accounts._people), [2, 3, 4])
            ask(5, accounts.TTL + 5.0)  # 2 и 3 просрочены — уходят они, свежий 4 остаётся
            self.assertEqual(list(accounts._people), [4, 5])

    def test_forget_makes_the_next_question_go_to_the_social_network(self):
        with self.answer(None, alias="naruto") as call:
            with patch.object(accounts, "_ids", accounts.OrderedDict({"naruto": (7, accounts.time.monotonic())})):
                accounts.resolve_handle("naruto")
                accounts.forget(7)
                self.assertNotIn("naruto", accounts._ids)  # alias мог смениться — спросить заново
            accounts.by_id(7)
        self.assertEqual(call.call_count, 2)


if __name__ == "__main__":
    unittest.main()
