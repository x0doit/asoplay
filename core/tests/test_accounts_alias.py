"""
Память открытого профиля (З23, core/classes/accounts.py): alias → id помнится ALIAS_TTL, человек по id — TTL. Новый
владелец alias виден через ALIAS_TTL, а не через минуту; освободившийся alias — «нет» через ALIAS_TTL; событие о
прежнем владельце (forget) действует сразу; соцсеть легла — прошлый ответ любой давности, а не 503; три одновременных
вопроса при пустой памяти — три /resolve (запросы не склеиваются, число записано здесь). Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import threading
import unittest
from collections import OrderedDict
from unittest.mock import patch

from core.classes import accounts, as_api
from core.tests.thread_waits import HOLD, joined


class Network:
    """Поддельная соцсеть: aliases — alias → id, users — id → alias; calls — какие адреса спрошены, по порядку."""

    def __init__(self):
        self.aliases, self.users, self.calls, self.barrier = {"kira": 10}, {10: "kira", 20: "rin"}, [], None

    def call(self, method, path, timeout=None):
        self.calls.append(path)
        if path.startswith("/resolve?alias="):
            if self.barrier:  # одновременные вопросы ждут друг друга здесь, если их и правда несколько
                try:
                    self.barrier.wait()
                except threading.BrokenBarrierError:
                    pass
            uid = self.aliases.get(path.split("=", 1)[1])
            if uid is None:
                raise as_api.ASApiError(404, "not_found")
            return {"type": "user", "id": uid}
        uid = int(path.rsplit("/", 1)[1])
        return {"id": uid, "alias": self.users[uid], "first_name": f"User{uid}"}

    def count(self, prefix):
        return sum(1 for path in self.calls if path.startswith(prefix))


class AliasMemory(unittest.TestCase):
    def setUp(self):
        self.net, self.now = Network(), [1000.0]
        for item in (patch.object(accounts, "_ids", OrderedDict()), patch.object(accounts, "_people", OrderedDict()),
                     patch.object(accounts, "_retry", {}), patch.object(accounts.as_api, "call", self.net.call),
                     patch.object(accounts.time, "monotonic", lambda: self.now[0]),
                     patch.object(accounts.as_health, "down", return_value=False)):
            item.start()
            self.addCleanup(item.stop)

    def resolve(self, handle="kira"):
        found = accounts.resolve_handle(handle)
        return found and found["id"]

    def move_kira(self):
        """A (10) теперь «kira2», B (20) взял «kira»; события соцсети нет."""
        self.net.aliases, self.net.users = {"kira": 20, "kira2": 10}, {10: "kira2", 20: "kira"}

    def test_a_new_owner_of_an_alias_is_shown_after_alias_ttl_not_after_a_minute(self):
        self.assertEqual(self.resolve(), 10)
        self.move_kira()
        self.now[0] += accounts.ALIAS_TTL - 1
        self.assertEqual(self.resolve(), 10, "inside ALIAS_TTL the old answer is kept: a foreign profile's window")
        self.now[0] += 2
        self.assertEqual(self.resolve(), 20)

    def test_a_freed_alias_is_not_found_after_alias_ttl(self):
        self.assertEqual(self.resolve(), 10)
        self.net.aliases, self.net.users[10] = {"kira2": 10}, "kira2"
        self.now[0] += accounts.ALIAS_TTL + 1
        self.assertIsNone(self.resolve())

    def test_the_person_is_kept_ttl_and_the_alias_answer_alias_ttl(self):
        self.resolve()
        self.now[0] += accounts.ALIAS_TTL + 1
        self.resolve()
        self.assertEqual([self.net.count("/resolve"), self.net.count("/users/")], [2, 1])
        self.now[0] += accounts.TTL
        self.resolve()
        self.assertEqual([self.net.count("/resolve"), self.net.count("/users/")], [3, 2])

    def test_an_event_about_the_old_owner_works_at_once(self):
        self.assertEqual(self.resolve(), 10)
        self.move_kira()
        accounts.forget(10)  # profile_info о прежнем владельце (realtime_social.profile_changed)
        self.assertEqual(self.resolve(), 20)

    def test_the_social_network_down_serves_the_last_answer_however_old(self):
        self.assertEqual(self.resolve(), 10)
        self.now[0] += accounts.ALIAS_TTL + 10
        with patch.object(accounts.as_health, "down", return_value=True):
            self.assertEqual(self.resolve(), 10)  # не 503: прошлый ответ, хоть ему и больше ALIAS_TTL
            with self.assertRaises(accounts.Unavailable):
                self.resolve("nobody")  # без прошлого ответа — 503, как было
        self.assertEqual(self.net.count("/resolve"), 1)  # в окне сбоя соцсеть не спрашивают

    def test_three_lookups_at_once_on_an_empty_memory_ask_three_times(self):
        self.net.barrier = threading.Barrier(3, timeout=HOLD)  # встреча трёх держит дольше сторожа joined
        found = []
        threads = [threading.Thread(target=lambda: found.append(self.resolve())) for _ in range(3)]
        for thread in threads:
            thread.start()
        joined(self, threads)
        self.assertEqual(found, [10, 10, 10])
        self.assertEqual(self.net.count("/resolve"), 3)  # не склеиваются: каждый вопрос с пустой памятью — /resolve


if __name__ == "__main__":
    unittest.main()
