"""
Пул соединений (core/classes/db_pool.py) на настоящей базе: соединение после возврата видит строки, записанные после
его прошлого чтения (то же соединение — тот же CONNECTION_ID()); соединение, из блока которого вышло исключение, в пул
не возвращается; свободное соединение, убитое сервером, выдача отбрасывает ping'ом, и вызывающий ошибки не видит;
замок GET_LOCK своего соединения (own) свободен после выхода, хотя RELEASE_LOCK не было; выключение закрывает свободные.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Пишет в базу (строка aviev_task_runs с именем NAME, удаляется в конце), поэтому по умолчанию пропускается: идёт только
при AV_TESTS_DB=1 и только на базе этой машины, иначе отказ. Ожидания — по признакам (поток сервера ушёл, замок
свободен), не по времени.
"""
import os
import time
import unittest
from datetime import datetime
from unittest.mock import patch

from core.classes import db, db_pool
from core.config import config, env
from core.tests.test_lists_sweep_db import _local

NAME = "asoplay-guard-pool"
LOCK = "asoplay:guard-pool"
SIGN_WAIT = 5.0  # секунд ждать признака на сервере


def _own(sql: str, params: tuple = ()) -> list[tuple]:
    """Запрос своим соединением мимо пула, с commit."""
    with db.connect(own=True) as conn:
        cur = conn.cursor()
        cur.execute(sql, params)
        rows = list(cur.fetchall())
        conn.commit()
    return rows


def _until(sql: str, params: tuple, want) -> bool:
    """Ждать, пока первая колонка ответа своего соединения не станет want, не дольше SIGN_WAIT."""
    deadline = time.monotonic() + SIGN_WAIT
    while _own(sql, params)[0][0] != want:
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.05)
    return True


class PoolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if os.environ.get("AV_TESTS_DB") != "1":
            raise unittest.SkipTest("пишет в базу: только с AV_TESTS_DB=1 (core/tests/README.md)")
        env.load()
        host = config.db_settings()["host"]
        if not _local(host):
            raise RuntimeError(f"AV_TESTS_DB=1, но база не на этой машине ({host}) — отказ")
        cls.addClassCleanup(_own, "DELETE FROM aviev_task_runs WHERE name = %s", (NAME,))

    def setUp(self):
        self.assertIsNone(db._pool, "пул уже включён")
        db.pool_on()
        self.addCleanup(db.pool_off)
        self.pool = db._pool

    def pooled(self, sql: str, params: tuple = ()) -> tuple[int, list[tuple]]:
        """Запрос соединением из пула, без commit: CONNECTION_ID() и строки."""
        with db.connect() as conn:
            cur = conn.cursor()
            cur.execute("SELECT CONNECTION_ID()")
            cid = cur.fetchone()[0]
            cur.execute(sql, params)
            return cid, list(cur.fetchall())

    def test_a_returned_connection_sees_rows_committed_after_its_last_read(self):
        old, new = datetime(2000, 1, 1, 1, 0), datetime(2000, 1, 1, 2, 0)
        _own("INSERT INTO aviev_task_runs (name, started_at) VALUES (%s, %s)"
             " ON DUPLICATE KEY UPDATE started_at = VALUES(started_at)", (NAME, old))
        read = "SELECT started_at FROM aviev_task_runs WHERE name = %s"
        first, before = self.pooled(read, (NAME,))  # только чтение: снимок открыт, commit нет
        _own("UPDATE aviev_task_runs SET started_at = %s WHERE name = %s", (new, NAME))
        second, after = self.pooled(read, (NAME,))
        self.assertEqual(second, first, "то же соединение, иначе проверка проходит даром")
        self.assertEqual((before, after), ([(old,)], [(new,)]))
        self.assertEqual((self.pool.counts["opened"], self.pool.counts["reused"]), (1, 1))

    def test_a_block_that_raised_does_not_give_its_connection_back(self):
        with self.assertRaises(ZeroDivisionError):
            with db.connect() as conn:
                cur = conn.cursor()
                cur.execute("SELECT CONNECTION_ID()")
                failed = cur.fetchone()[0]
                1 / 0
        again, _ = self.pooled("SELECT 1")
        self.assertNotEqual(again, failed)
        self.assertFalse(conn.open)
        self.assertEqual((self.pool.counts["raised"], self.pool.counts["opened"]), (1, 2))

    def test_an_idle_connection_killed_by_the_server_is_dropped_by_ping_unseen(self):
        killed, _ = self.pooled("SELECT 1")
        _own("KILL %s", (killed,))
        gone = "SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE ID = %s"
        self.assertTrue(_until(gone, (killed,), 0), "поток сервера не ушёл")
        with patch.object(db_pool, "PING_AFTER", -1.0):  # ping при каждой выдаче, без ожидания простоя
            again, rows = self.pooled("SELECT 1")
        self.assertNotEqual(again, killed)
        self.assertEqual((rows, self.pool.counts["broken"], self.pool.counts["opened"]), ([(1,)], 1, 2))

    def test_a_lock_left_on_an_own_connection_is_free_after_the_block(self):
        with db.connect(own=True) as conn:
            cur = conn.cursor()
            cur.execute("SELECT GET_LOCK(%s, 0)", (LOCK,))
            self.assertEqual(cur.fetchone()[0], 1)
        self.assertTrue(_until("SELECT IS_FREE_LOCK(%s)", (LOCK,), 1), "замок не освободился")
        self.assertEqual((len(self.pool._idle), self.pool.counts["opened"]), (0, 0))

    def test_switching_the_pool_off_closes_the_idle_connections(self):
        with db.connect(), db.connect():  # два сразу — два свободных после выхода
            pass
        idle = [item[0] for item in self.pool._idle]
        self.assertEqual(len(idle), 2)
        with self.assertLogs("asoplay.db", "INFO") as logs:
            db.pool_off()
        self.assertEqual([c.open for c in idle], [False, False])
        self.assertIsNone(db._pool)
        self.assertIn("idle closed 2, still in use 0", logs.output[0])


if __name__ == "__main__":
    unittest.main()
