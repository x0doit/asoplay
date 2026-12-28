"""
Shield: списки фильтров обновляются по расписанию, недоступный список берётся из устаревшего кеша и не мешает
остальным, в кеше при старте читаются только настроенные списки. Следующее обновление — к ближайшему истечению
кеша, не скачавшийся список — снова через 15 минут, те же тексты заново не разбираются; wait_ready не ждёт после
первого прохода, refreshing — только пока проход идёт.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import httpx

from core.classes.adblock import engine as E, lists as L
from core.config import config
from core.tests.async_waits import Waits

A = "https://lists.example/a.txt"
B = "https://lists.example/b.txt"


class EngineTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        patcher = mock.patch.object(config, "ADBLOCK_CACHE_DIR", self.dir)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self.tmp.cleanup)
        self.e = E.AdblockEngine()
        self.e.enabled = True
        self.e.filter_urls = (A, B)

    def cache(self, url, text, age=0.0):
        path = L._cache_file(url)
        path.write_text(text, encoding="utf-8")
        old = time.time() - age
        os.utime(path, (old, old))

    def transport(self, answers):
        def handler(request):
            body = answers.get(str(request.url))
            return httpx.Response(200, text=body) if body is not None else httpx.Response(503)
        real = httpx.AsyncClient

        def client(*args, **kwargs):
            kwargs["transport"] = httpx.MockTransport(handler)
            return real(*args, **kwargs)
        return mock.patch.object(L.httpx, "AsyncClient", client)

    async def test_a_dead_list_falls_back_to_stale_cache_and_others_still_load(self):
        self.cache(A, "||stale-a.example^\n", age=10 * 86400)
        with self.transport({B: "||fresh-b.example^\n"}):
            await self.e._refresh()
        self.assertEqual(self.e.rules.loaded_filters, 2)
        self.assertTrue(self.e.should_block("https://stale-a.example/x")[0])
        self.assertTrue(self.e.should_block("https://fresh-b.example/x")[0])

    async def test_first_dead_list_does_not_drop_the_rest(self):
        with self.transport({B: "||fresh-b.example^\n"}):
            await self.e._refresh()
        self.assertTrue(self.e.should_block("https://fresh-b.example/x")[0])

    async def test_startup_reads_only_configured_lists(self):
        self.cache(A, "||a.example^\n")
        self.cache("https://removed.example/list.txt", "||removed.example^\n")
        await self.e._load_cached()
        self.assertTrue(self.e.should_block("https://a.example/")[0])
        self.assertFalse(self.e.should_block("https://removed.example/")[0])

    async def test_lists_are_refreshed_again_after_ttl(self):
        calls = 0

        async def refresh():
            nonlocal calls
            calls += 1
            if calls == 3:
                raise asyncio.CancelledError
        self.e.cache_ttl = 0
        with mock.patch.object(self.e, "_refresh", refresh):
            with self.assertRaises(asyncio.CancelledError):
                await self.e._refresh_forever()
        self.assertEqual(calls, 3)

    async def test_a_crash_in_one_refresh_does_not_stop_the_schedule(self):
        calls = 0

        async def refresh():
            nonlocal calls
            calls += 1
            if calls == 1:
                raise RuntimeError("boom")
            raise asyncio.CancelledError
        self.e.cache_ttl = 0
        with mock.patch.object(self.e, "_refresh", refresh), self.assertLogs("asoplay.adblock", "ERROR"):
            with self.assertRaises(asyncio.CancelledError):
                await self.e._refresh_forever()
        self.assertEqual(calls, 2)

    async def test_wait_ready_does_not_wait_after_a_failed_first_pass(self):
        with self.transport({}), self.assertLogs("asoplay.adblock", "WARNING"):
            await self.e.startup()
            self.addAsyncCleanup(self.e.shutdown)
            await asyncio.wait_for(self.e._first_pass.wait(), timeout=5)
        self.assertEqual(self.e.rules.loaded_filters, 0)
        self.assertFalse(self.e._refresh_task.done())
        # Признаки, а не часы (З19.3): после неудачного первого прохода wait_ready кончает за один шаг цикла и не просит
        # ни одного wait_for, даже на уже наступившем событии. asked растёт только от wait_ready: E.asyncio.wait_for
        # зовёт только она, фоновый цикл обновления живёт в lists.py со своим asyncio
        waits = Waits()
        with mock.patch.object(E, "asyncio", waits):
            ready = asyncio.ensure_future(self.e.wait_ready())
            await asyncio.sleep(0)                           # один шаг цикла: кто не ждёт, кончает за него
            done = ready.done()
            await asyncio.wait_for(ready, 5)                 # страховка: ждущий без срока код падает, а не висит
        self.assertEqual((done, waits.asked), (True, []))

    async def test_wait_ready_waits_for_the_first_pass_while_it_runs(self):
        # З28, признаками: проход ещё идёт — wait_ready ждёт его событие одним wait_for со сроком 1.5 и выходит, как
        # только событие поставлено: ему на это нужен 1 шаг цикла, даём 20
        self.e._first_pass, waits = asyncio.Event(), Waits()
        with mock.patch.object(E, "asyncio", waits):
            ready = asyncio.ensure_future(self.e.wait_ready())
            await asyncio.sleep(0)
            waiting = not ready.done()
            self.e._first_pass.set()
            for _ in range(20):
                await asyncio.sleep(0)
            returned = ready.done()
            await asyncio.wait_for(ready, 5)                 # страховка: не вышедший код падает, а не висит
        self.assertEqual((waiting, returned, waits.asked), (True, True, [1.5]))

    async def test_wait_ready_gives_up_quietly_when_the_pass_outlasts_its_limit(self):
        # З28: проход не кончился за срок — wait_ready выходит молча, поиск видео идёт без свежих списков
        self.e._first_pass, waits = asyncio.Event(), Waits(expire=True)
        with mock.patch.object(E, "asyncio", waits):
            await asyncio.wait_for(self.e.wait_ready(), 5)   # TimeoutError наружу — провал, а не тихий выход
        self.assertEqual(waits.asked, [1.5])

    async def test_refreshing_is_true_only_while_a_pass_runs(self):
        seen = []

        async def refresh():
            seen.append(("pass", self.e.status()["refreshing"]))

        def next_wait():
            seen.append(("between", self.e.status()["refreshing"]))
            raise asyncio.CancelledError
        with mock.patch.object(self.e, "_refresh", refresh), mock.patch.object(self.e, "_next_wait", next_wait):
            with self.assertRaises(asyncio.CancelledError):
                await self.e._refresh_forever()
        self.assertEqual(seen, [("pass", True), ("between", False)])

    def test_next_wait_is_the_soonest_cache_expiry_between_retry_and_ttl(self):
        self.e.cache_ttl = 86400
        self.cache(A, "a", age=0)
        self.cache(B, "b", age=86400 - 3600)
        self.assertAlmostEqual(self.e._next_wait(), 3600, delta=5)
        self.cache(B, "b", age=0)
        self.assertAlmostEqual(self.e._next_wait(), 86400, delta=5)
        self.cache(B, "b", age=86400 + 60)  # кеш истёк, а список не скачался
        self.assertEqual(self.e._next_wait(), L.LIST_RETRY)
        L._cache_file(B).unlink()  # кеша нет вовсе
        self.assertEqual(self.e._next_wait(), L.LIST_RETRY)

    async def test_a_cache_expiring_within_retry_is_fetched_with_the_rest(self):
        self.cache(A, "||old-a.example^\n", age=self.e.cache_ttl - 60)
        self.cache(B, "||b.example^\n")
        with self.transport({A: "||new-a.example^\n"}):
            await self.e._refresh()
        self.assertTrue(self.e.should_block("https://new-a.example/x")[0])
        self.assertFalse(self.e.should_block("https://old-a.example/x")[0])
        self.assertTrue(self.e.should_block("https://b.example/x")[0])

    async def test_the_same_texts_are_not_parsed_again(self):
        self.cache(A, "||a.example^\n")
        self.cache(B, "||b.example^\n")
        counted = mock.patch.object(L.rules, "compile_rules", side_effect=L.rules.compile_rules)
        with self.transport({}), counted as built:
            await self.e._load_cached()
            await self.e._refresh()  # кеш свежий: те же тексты, что при старте
            self.assertEqual(built.call_count, 1)
            self.cache(B, "||b2.example^\n")
            await self.e._refresh()
            self.assertEqual(built.call_count, 2)
        self.assertTrue(self.e.should_block("https://b2.example/x")[0])


if __name__ == "__main__":
    unittest.main()
