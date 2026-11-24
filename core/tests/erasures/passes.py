"""
Решения по таблицам и проход стирания: запрос за запросом с параметрами, COMMIT и ROLLBACK; стопы без сдвига
курсора, полный проход, страницы по сырой длине, журнал без людей.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import patch

from core.classes import as_api
from core.functions import daily_slots, erasure_rules, erasures
from core.tests.erasures.lib import LOCK, PEOPLE, RELEASE, TABLES, Base, ask, page, person, start


class Rules(unittest.TestCase):
    def test_the_decisions_are_the_agreed_ones(self):
        # Договор (§18) и слово владельца: эти 13 — стереть, жалобы — без автора, журнал и подписи модераторов — не
        # трогать. Поменять решение — поменять и эту проверку, осознанно
        self.assertEqual(list(erasure_rules.ERASE), [(table, "user_id") for table in TABLES])
        self.assertEqual(list(erasure_rules.WITHOUT_AUTHOR), [("aviev_reports", "user_id")])
        self.assertEqual({key for key in erasure_rules.UNTOUCHED if key[1]}, {
            ("aviev_admin_audit", "user_id"), ("aviev_reports", "updated_by"), ("aviev_title_flags", "updated_by"),
            ("aviev_site_settings", "updated_by")})


class Pass(Base):
    def test_each_person_is_one_transaction_with_its_cursor_in_id_order(self):
        result, text = self.logged(erasures.run_pass)
        self.assertEqual(self.conn.sql, start() + person(41) + person(42) + RELEASE)
        rows = {**dict.fromkeys(erasure_rules.ERASE.values(), 4), "жалобы без автора": 2}
        self.assertEqual(result, {"people": 2, "rows": rows, "cursor": (40, 42), "complete": True})
        self.assertIn("Erasures: 2 people, rows: списки 4, оценки 4", text)
        self.assertIn("cursor 40 → 42", text)
        self.announce.assert_called_once_with()

    def test_a_database_failure_rolls_the_person_back_and_stops_at_the_last_success(self):
        self.fail_on = PEOPLE[42]
        with self.assertLogs(level="DEBUG") as logs, self.assertRaises(RuntimeError):
            erasures.run_pass()
        text = "\n".join(logs.output)
        self.assertEqual(self.conn.sql, start() + person(41) + person(42)[:3] + [("ROLLBACK", ())] + RELEASE)
        self.assertIn("Erasure stopped at record 42: RuntimeError", text)
        self.assertIn("1 people", text)  # итог стёртых до сбоя — в журнал всё равно
        self.assertIn("cursor 40 → 41; stopped before the end", text)
        self.announce.assert_called_once_with()  # жалобы первого уже без автора — кадр панели и при сбое
        self.assertNotIn("9999999", text)

    def test_the_social_network_has_the_last_word_before_anything_is_erased(self):
        self.users = {PEOPLE[42]: {"id": PEOPLE[42]}}  # соцсеть его ещё отдаёт: стирать нельзя
        result, text = self.logged(erasures.run_pass)
        self.assertEqual(self.conn.sql, start() + person(41) + person(42)[:1] + RELEASE)
        self.assertEqual((result["people"], result["cursor"], result["complete"]), (1, (40, 41), False))
        self.assertIn("ERROR:asoplay.erasures:Erasure record 42: the social network still has the person", text)
        self.conn.sql.clear()
        self.pages, self.users = [page(42, 41)], {PEOPLE[41]: as_api.ASApiError(503, "unavailable")}
        result, text = self.logged(erasures.run_pass)  # не ответила о человеке — тоже стоп, ничего не стёрто
        self.assertEqual(self.conn.sql, start() + person(41)[:1] + RELEASE)
        self.assertIn("did not answer about record 41 (503 unavailable)", text)

    def test_the_list_not_answering_keeps_the_cursor(self):
        self.pages = [as_api.ASApiError(503, "unavailable")]
        result, text = self.logged(erasures.run_pass)
        self.assertEqual(self.conn.sql, start() + RELEASE)
        self.assertEqual(result, {"people": 0, "rows": {}, "cursor": (40, 40), "complete": False})
        self.assertIn("did not answer (503 unavailable)", text)

    def test_a_broken_record_stops_the_pass_without_moving_the_cursor(self):
        good = {"id": 41, "user_id": PEOPLE[41]}
        self.pages = [{"items": [{"id": 43, "user_id": PEOPLE[43]}, {"id": 42, "user_id": 0}, good]}]
        result, text = self.logged(erasures.run_pass)
        self.assertEqual(self.conn.sql, start() + person(41) + RELEASE)  # 43 — за испорченной: не трогаем
        self.assertEqual((result["cursor"], result["complete"]), ((40, 41), False))
        self.assertIn("ERROR:asoplay.erasures:Erasure record 42 is broken: stopped", text)
        for answer in ({"items": [good, {"user_id": PEOPLE[42]}]}, {"items": [good, {"id": 0, "user_id": 1}]},
                       {"items": [good, {"id": True, "user_id": 1}]}, {"items": [good, "42"]}, {"items": None}, "x"):
            with self.subTest(answer=answer):  # где такая запись в порядке — не знаем: страница целиком ждёт
                self.conn.sql.clear()
                self.pages = [answer]
                _, text = self.logged(erasures.run_pass)
                self.assertEqual(self.conn.sql, start() + RELEASE)
                self.assertIn("Erasure record (no valid id) is broken", text)

    def test_pages_go_on_by_the_raw_length_and_never_in_a_circle(self):
        with patch.object(erasures, "PAGE", 2):
            self.pages = [page(42, 41), page(43)]
            self.assertEqual(erasures.run_pass()["complete"], True)
            expected = start(40, 2) + person(41) + person(42) + [ask(42, 2)] + person(43)
            self.assertEqual(self.conn.sql, expected + RELEASE)
            self.conn.sql.clear()
            self.cursor, self.pages = 41, [page(41, 42)]  # одна уже стёрта, но страница полная — за ней следующая
            self.assertEqual(erasures.run_pass()["cursor"], (41, 42))
            self.assertEqual(self.conn.sql, start(41, 2) + person(42) + [ask(42, 2)] + RELEASE)
            self.conn.sql.clear()
            self.cursor, self.pages = 42, [page(41, 42)]  # соцсеть не учла after: полная страница, а нового нет
            result, text = self.logged(erasures.run_pass)
        self.assertEqual(self.conn.sql, start(42, 2) + RELEASE)
        self.assertFalse(result["complete"])
        self.assertIn("full page with nothing after record 42: stopped", text)

    def test_a_full_pass_starts_from_zero_and_leaves_the_cursor(self):
        self.pages = [page(42, 39, 41)]
        result, text = self.logged(lambda: erasures.run_pass(full=True))
        expected = start(0) + person(39, cursor=False) + person(41, cursor=False) + person(42, cursor=False)
        self.assertEqual(self.conn.sql, expected + RELEASE)
        self.assertEqual((result["people"], result["cursor"], result["complete"]), (3, (40, 40), True))
        self.assertIn("Erasures (full): 3 people", text)

    def test_a_stop_ends_the_pass_between_people_and_the_list_is_not_complete(self):
        self.stop_at = 41
        result = erasures.run_pass()
        self.assertEqual(self.conn.sql, start() + person(41) + RELEASE)
        self.assertEqual((result["people"], result["cursor"], result["complete"]), (1, (40, 41), False))
        erasures._stop.clear()
        self.pages, self.stop_at = [page(42)], 42  # и на последнем человеке короткой страницы — не конец
        self.assertFalse(erasures.run_pass()["complete"])

    def test_another_process_holds_the_lock(self):
        self.locked = 0
        self.assertEqual(erasures.run_pass(), daily_slots.BUSY)
        self.assertEqual(self.conn.sql, [("SELECT GET_LOCK(%s, 0)", LOCK)])

    def test_nothing_to_erase_is_quiet_and_reports_untouched_are_not_announced(self):
        self.pages = [page()]
        with self.assertNoLogs(level="DEBUG"):
            self.assertEqual(erasures.run_pass()["complete"], True)
        self.reports, self.pages = 0, [page(41)]
        erasures.run_pass()
        self.announce.assert_not_called()
        self.reports, self.pages = 1, [page(41)]
        with patch.object(erasures, "announce_reports", None):  # хаб не связал — кадра нет, проход не падает
            self.assertEqual(erasures.run_pass()["people"], 1)
