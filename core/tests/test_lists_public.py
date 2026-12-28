"""
Списки человека в открытом профиле — то, что видно посторонним на /profile/… и /@handle: counts_for и items_for
из core/functions/lists_public.py. Счётчики — по каждому статусу и избранному; записи одного статуса или избранного —
свежие сверху и не больше 200; неизвестный статус — пусто и без запроса к базе. user_id и статус уходят в SQL
параметрами, не склейкой. Без базы: поддельное соединение записывает SQL с параметрами и отвечает строками.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import contextlib
import unittest
from datetime import datetime
from unittest.mock import patch

from core.functions import lists, lists_public
from core.tests.as_events.lib import FakeConn

USER = 987654321  # id только для сверки параметров: базы нет, человека с ним тоже
AT = datetime(2026, 11, 30, 6, 0, 5)
ROW = (52991, "watching", "auto", 1, "Провожающая в последний путь Фрирен", "https://example.test/52991.jpg", AT)
EVERY = (*lists.STATUSES, "favorite")


@contextlib.contextmanager
def answering(answer):
    """connect() списков отдаёт поддельное соединение с ответом answer(sql, params) → (строки, rowcount)."""
    conn = FakeConn(answer)
    with patch.object(lists_public, "connect", return_value=conn):
        yield conn


def counts_answer(by_status, favourites):
    """Ответ базы на два запроса counts_for: по статусам — by_status, избранных — favourites."""
    return lambda sql, params: (by_status, len(by_status)) if "GROUP BY status" in sql else ([(favourites,)], 1)


def echo(sql, params):
    """Ответ базы на выборку одного статуса: одна запись в том статусе, о котором спросили."""
    return [ROW[:1] + params[1:] + ROW[2:]], 1


class ParametersCase(unittest.TestCase):
    """Общая сверка: каждый запрос берёт user_id параметром, числа в тексте SQL нет."""

    def assert_parameterised(self, conn):
        self.assertTrue(conn.sql)
        for sql, params in conn.sql:
            self.assertIn("user_id=%s", sql)
            self.assertNotIn(str(USER), sql)
            self.assertEqual(params[0], USER)


class CountsTests(ParametersCase):
    """counts_for: сколько тайтлов в каждом статусе и в избранном."""

    def test_every_status_and_the_favourites_are_counted(self):
        rows = [("watching", 3), ("planned", 1), ("completed", 7), ("dropped", 2), ("postponed", 4)]
        with answering(counts_answer(rows, 5)) as conn:
            counts = lists_public.counts_for(USER)
        self.assertEqual(counts, {"watching": 3, "planned": 1, "completed": 7, "dropped": 2, "postponed": 4,
                                  "favorite": 5})
        self.assertEqual([params for _, params in conn.sql], [(USER,), (USER,)])
        self.assert_parameterised(conn)

    def test_a_status_without_titles_is_zero_and_a_foreign_status_is_left_out(self):
        with answering(counts_answer([("watching", 2), ("rewatching", 9)], 0)):
            counts = lists_public.counts_for(USER)
        self.assertEqual(counts, {"watching": 2, "planned": 0, "completed": 0, "dropped": 0, "postponed": 0,
                                  "favorite": 0})

    def test_an_empty_list_counts_nothing(self):
        with answering(counts_answer([], 0)):
            self.assertEqual(lists_public.counts_for(USER), dict.fromkeys(EVERY, 0))

    def test_statuses_are_counted_without_empty_ones_and_favourites_by_the_flag(self):
        with answering(counts_answer([], 0)) as conn:
            lists_public.counts_for(USER)
        by_status, favourites = (sql for sql, _ in conn.sql)
        self.assertIn("WHERE user_id=%s AND status IS NOT NULL GROUP BY status", by_status)
        self.assertIn("WHERE user_id=%s AND is_favorite=1", favourites)


class ItemsTests(ParametersCase):
    """items_for: записи одного статуса или избранного."""

    def test_each_status_reads_only_its_own_entries(self):
        for status in lists.STATUSES:
            with self.subTest(status=status), answering(echo) as conn:
                items = lists_public.items_for(USER, status)
            (sql, params), = conn.sql
            self.assertEqual(params, (USER, status))
            self.assertIn("WHERE user_id=%s AND status=%s", sql)
            self.assertNotIn("is_favorite=1", sql)
            self.assertEqual([item["status"] for item in items], [status])

    def test_favourites_are_read_by_the_flag_not_by_a_status(self):
        with answering(lambda sql, params: ([ROW], 1)) as conn:
            items = lists_public.items_for(USER, "favorite")
        (sql, params), = conn.sql
        self.assertEqual(params, (USER,))
        self.assertIn("WHERE user_id=%s AND is_favorite=1", sql)
        self.assertNotIn("status=%s", sql)
        self.assertEqual([item["mal_id"] for item in items], [52991])

    def test_an_entry_shows_its_fields_and_empty_text_where_the_row_has_none(self):
        rows = [ROW[:1] + ("completed", "manual") + ROW[3:],
                (1535, "completed", "auto", 0, None, None, None)]
        with answering(lambda sql, params: (rows, 2)):
            items = lists_public.items_for(USER, "completed")
        self.assertEqual(items, [
            {"mal_id": 52991, "status": "completed", "status_source": "manual", "is_favorite": True,
             "title": ROW[4], "poster_url": ROW[5], "updated_at": "2026-11-30T06:00:05"},
            {"mal_id": 1535, "status": "completed", "status_source": "auto", "is_favorite": False,
             "title": "", "poster_url": "", "updated_at": None},
        ])
        self.assertIs(items[0]["is_favorite"], True)

    def test_entries_come_newest_first_and_at_most_200_and_none_is_an_empty_list(self):
        for status in EVERY:
            with self.subTest(status=status), answering(lambda sql, params: ([], 0)) as conn:
                self.assertEqual(lists_public.items_for(USER, status), [])
            self.assertTrue(conn.sql[0][0].endswith("ORDER BY updated_at DESC LIMIT 200"), conn.sql[0][0])

    def test_user_id_and_status_go_as_parameters(self):
        for status in EVERY:
            with self.subTest(status=status), answering(lambda sql, params: ([], 0)) as conn:
                lists_public.items_for(USER, status)
            self.assert_parameterised(conn)
            self.assertNotIn(f"'{status}'", conn.sql[0][0])

    def test_an_unknown_status_gives_nothing_and_asks_nothing(self):
        for status in ("", "rewatching", "favorites", None, "watching' OR '1'='1"):
            with self.subTest(status=status), answering(lambda sql, params: ([ROW], 1)) as conn:
                self.assertEqual(lists_public.items_for(USER, status), [])
            self.assertEqual(conn.sql, [])


if __name__ == "__main__":
    unittest.main()
