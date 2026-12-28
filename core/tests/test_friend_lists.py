"""
Статусы друзей в списках по живому соединению: смена списков человека — его вкладкам кадр «lists», как раньше, а его
друзьям на сайте — friend_lists {user_id, items: [{mal_id, status}]}; скрыл списки — им friend_lists {hidden: true}, и
статусов больше нет; снял скрытие — {hidden: false}. Решает privacy.lists_shown — то же правило, что у
GET /account/friends/title/{id} (его проверяет test_presence, друзья на тайтле).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import patch

from core.functions import privacy as privacy_rules
from core.tests.realtime_harness import HubCase

ENTRY = {"mal_id": 52991, "status": "watching", "status_source": "manual", "is_favorite": True}
GONE = {"mal_id": 5114, "status": None, "status_source": None, "is_favorite": False}  # запись убрана из списков


class FriendLists(HubCase):
    """Сакура (1) и Наруто (2) — друзья, оба на сайте; Хината (3) на сайте, но Сакуре не друг."""

    def setUp(self):
        super().setUp()
        _, self.sakura = self.connect(1, "Сакура", friends={2})
        _, self.naruto = self.connect(2, "Наруто", friends={1})
        _, self.hinata = self.connect(3, "Хината")

    def test_a_list_change_reaches_the_person_and_friends_on_the_site(self):
        self.run_async(self.hub.lists_changed(1, [ENTRY, GONE]))
        self.assertEqual(self.sakura.events("lists"), [{"type": "lists", "items": [ENTRY, GONE]}])  # как раньше
        self.assertEqual(self.naruto.events("friend_lists"), [{"type": "friend_lists", "user_id": 1, "items": [
            {"mal_id": 52991, "status": "watching"}, {"mal_id": 5114, "status": None}]}])
        self.assertEqual((self.hinata.events("friend_lists"), self.sakura.events("friend_lists")), ([], []))

    def test_hidden_lists_are_taken_back_not_sent_and_reread_when_opened(self):
        self.privacy[1] = privacy_rules.Privacy(hide_lists=True)
        self.run_async(self.hub.privacy_changed(1))
        self.run_async(self.hub.lists_changed(1, [ENTRY]))
        self.assertEqual(self.naruto.events("friend_lists"), [{"type": "friend_lists", "user_id": 1, "hidden": True}])
        self.assertEqual((self.hinata.events("friend_lists"), len(self.sakura.events("lists"))), ([], 1))
        self.privacy[1] = privacy_rules.Privacy()  # снял скрытие: блоки друзей перечитают себя сами
        self.run_async(self.hub.privacy_changed(1, lists_opened=True))
        self.assertEqual(self.naruto.events("friend_lists")[1:],
                         [{"type": "friend_lists", "user_id": 1, "hidden": False}])

    def test_the_title_block_rule_decides(self):
        with patch.object(privacy_rules, "lists_shown", return_value=False) as shown:
            self.run_async(self.hub.lists_changed(1, [ENTRY]))
        self.assertEqual((self.naruto.events("friend_lists"), shown.call_count), ([], 1))


if __name__ == "__main__":
    unittest.main()
