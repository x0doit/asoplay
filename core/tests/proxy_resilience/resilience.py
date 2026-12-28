"""
Запросы наружу: свежий кеш, один общий запрос, пауза после сбоев и после 429 (по Retry-After) с отдачей старого
кеша, сроки, восстановление.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/proxy_resilience: вход (core/tests/test_proxy_resilience.py) собирает части по порядку.
"""
import asyncio
import email.utils
import time
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import HTTPException
from core.classes import disk_cache, http, http_cache
from core.tests.proxy_resilience.lib import Budget, silent


class ProxyResilienceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        http_cache._pending_fetches.clear()
        http_cache._upstream_retry_after.clear()
        http_cache._rate_limited.clear()
        http_cache._upstream_connect_failures.clear()
        self.client = Mock(request=AsyncMock(return_value=httpx.Response(200, json={"data": []})), aclose=AsyncMock())
        # Кеш подменён там, где его зовёт cached_fetch, — в http_cache (имена диска импортированы туда). Диск —
        # сторож: подмена, ушедшая в disk_cache, упадёт здесь, а не прочтёт настоящий кеш
        self.patches = [patch.object(http_cache, "cache_get", return_value=None),
                        patch.object(http_cache, "_cache_get_any", return_value=None),
                        patch.object(http_cache, "cache_put"),
                        patch.object(disk_cache, "_cache_path", side_effect=AssertionError("диск из проверки")),
                        patch.object(http, "get_client", new=AsyncMock(return_value=self.client)),
                        patch.object(http.vpn_bridge, "is_active", return_value=False)]
        self.mocks = [p.start() for p in self.patches]
        self.url = "https://graphql.anilist.co"

    async def asyncTearDown(self):
        for task in list(http_cache._pending_fetches.values()):
            task.cancel()
        await asyncio.gather(*list(http_cache._pending_fetches.values()), return_exceptions=True)
        http_cache._pending_fetches.clear()
        http_cache._upstream_retry_after.clear()
        http_cache._rate_limited.clear()
        http_cache._upstream_connect_failures.clear()
        for p in reversed(self.patches):
            p.stop()

    async def fetch(self, **kwargs):
        return await http_cache.cached_fetch("GET", self.url, ttl=60, **kwargs)

    async def test_fresh_cache_never_contacts_upstream(self):
        self.mocks[0].return_value = (b"cached", "application/json", 200)
        self.assertEqual((await self.fetch())[0], b"cached")
        self.client.request.assert_not_awaited()

    async def test_concurrent_identical_requests_share_one_upstream_call(self):
        await asyncio.gather(*[self.fetch() for _ in range(10)])
        self.client.request.assert_awaited_once()

    async def test_a_late_identical_request_joins_the_fetch_instead_of_passing_it(self):
        # Порядок потоков задан событием: у второго вызова чтение устаревшего кеша кончается после первого целиком.
        # Общий запрос, заведённый после чтения кеша, в этот миг уже снят — и второй пошёл бы наверх сам
        first_done, reads = asyncio.Event(), []

        async def read_any(key):
            reads.append(key)
            if len(reads) > 1:
                await first_done.wait()

        with patch.object(http_cache, "cache_read_any", read_any):
            first, second = asyncio.create_task(self.fetch()), asyncio.create_task(self.fetch())
            await first
            first_done.set()
            await second
        self.client.request.assert_awaited_once()

    async def test_a_caller_who_leaves_does_not_cancel_the_fetch_of_the_others(self):
        asked, answer = asyncio.Event(), asyncio.Event()

        async def held(*args, **kwargs):
            asked.set()
            await answer.wait()
            return httpx.Response(200, json={"data": [1]})

        self.client.request.side_effect = held
        first, second = asyncio.create_task(self.fetch()), asyncio.create_task(self.fetch())
        await asked.wait()
        first.cancel()
        await asyncio.gather(first, return_exceptions=True)
        answer.set()
        self.assertEqual((await second)[2], 200)
        self.client.request.assert_awaited_once()

    async def test_repeated_connect_failure_opens_cooldown_and_serves_cache(self):
        self.mocks[1].return_value = (b"stale", "application/json", 200)
        self.client.request.side_effect = httpx.ConnectError("offline")
        self.assertEqual((await self.fetch())[0], b"stale")
        self.assertEqual((await self.fetch())[0], b"stale")
        self.assertEqual((await self.fetch())[0], b"stale")
        self.assertEqual(self.client.request.await_count, 2)
        self.assertLessEqual(self.client.request.call_args.kwargs["timeout"].read, 2.5)
        self.client.aclose.assert_not_awaited()

    async def test_cold_failure_has_a_total_deadline(self):
        # Признаки, а не часы (З19.3): апстрим молчит, срок попытки истекает сразу и сдвигает часы http_cache на себя.
        # Бюджет каталога 0.03 — одна попытка на весь бюджет, 504 без повтора и без паузы хоста
        budget = Budget()
        self.client.request.side_effect = silent
        with patch.object(http_cache, "time", budget.time), patch.object(http_cache, "asyncio", budget.asyncio):
            # паузы хоста (_paused) считают на настоящих часах: перенос их в http_cache сделал бы проверку неверной
            self.assertIs(http_cache._paused.__globals__["time"], time)
            with self.assertRaises(HTTPException) as error:
                await asyncio.wait_for(self.fetch(timeout=0.03), 5)   # страховка: код без срока падает, а не висит
        self.assertEqual(error.exception.status_code, 504)
        # waits — только сроки попыток к апстриму: другого wait_for (замка, семафора) на этом пути нет
        self.assertEqual((budget.waits, budget.sleeps), ([0.03], []))
        self.assertNotIn("graphql.anilist.co", http_cache._upstream_retry_after)
        self.client.request.side_effect = None
        self.assertEqual((await self.fetch())[2], 200)

    async def test_healthy_response_after_old_3_5_second_deadline_is_accepted(self):
        async def slow(*args, **kwargs):
            await asyncio.sleep(3.6)
            return httpx.Response(200, json={"data": [1]})
        self.client.request.side_effect = slow
        self.assertEqual((await self.fetch(timeout=5))[2], 200)
        self.assertFalse(http_cache._upstream_retry_after)

    async def test_one_slow_endpoint_does_not_disable_another(self):
        self.mocks[1].return_value = (b"stale", "application/json", 200)
        self.client.request.side_effect = httpx.ReadTimeout("slow query")
        self.assertEqual((await self.fetch())[0], b"stale")
        self.assertFalse(http_cache._upstream_retry_after)
        self.client.request.side_effect = None
        self.assertEqual((await self.fetch(params={"page": 2}))[2], 200)

    async def test_graphql_errors_are_not_cached_as_success(self):
        self.client.request.return_value = httpx.Response(200, json={"errors": [{"message": "offline"}]})
        await http_cache.cached_fetch("POST", "https://graphql.anilist.co", ttl=60)
        self.mocks[2].assert_not_called()

    async def test_current_shiki_host_keeps_bounded_catalog_timeout(self):
        await http_cache.cached_fetch("GET", "https://shikimori.io/api/animes", ttl=60, timeout=12)
        self.assertEqual(self.client.request.call_args.kwargs["timeout"].read, 10)

    async def test_a_429_pauses_that_upstream_for_its_retry_after(self):
        # Каталог и любой другой хост cached_fetch — одинаково
        for url, host in (("https://shikimori.io/api/animes", "shikimori.io"),
                          ("https://api.example.test/v1/titles", "api.example.test")):
            with self.subTest(host=host):
                self.url, self.mocks[1].return_value = url, None
                self.client.request.reset_mock()
                self.client.request.return_value = httpx.Response(429, headers={"retry-after": "20"})
                with self.assertRaises(HTTPException) as error:
                    await self.fetch(params={"search": "a"})
                self.assertEqual(error.exception.status_code, 503)
                self.assertEqual(self.client.request.await_count, 1)  # без повтора
                with self.assertRaises(HTTPException):
                    await self.fetch(params={"search": "b"})  # второй запрос к хосту на паузе в сеть не уходит
                self.assertEqual(self.client.request.await_count, 1)
                self.assertAlmostEqual(http_cache._rate_limited[host] - time.monotonic(), 20, delta=1)
                self.mocks[1].return_value = (b"stale", "application/json", 200)
                self.assertEqual((await self.fetch(params={"search": "c"}))[0], b"stale")  # пока пауза — устаревший кеш
                http_cache._rate_limited[host] = time.monotonic() - 1
                self.client.request.return_value = httpx.Response(200, json=[])
                self.assertEqual((await self.fetch(params={"search": "d"}))[2], 200)  # пауза прошла

    async def test_an_answer_in_flight_does_not_lift_a_429_pause(self):
        self.url = "https://shikimori.io/api/animes"

        async def answer(method, url, **kw):  # медленный 200 и быстрый 429 — одновременно: двое ищут, карточка в пути
            if kw["params"]["search"] == "slow":
                await asyncio.sleep(0.2)
                return httpx.Response(200, json=[])
            return httpx.Response(429, headers={"retry-after": "60"})
        self.client.request.side_effect = answer
        results = await asyncio.gather(self.fetch(params={"search": "slow"}), self.fetch(params={"search": "fast"}),
                                       return_exceptions=True)
        self.assertEqual((results[0][2], results[1].status_code), (200, 503))
        with self.assertRaises(HTTPException):
            await self.fetch(params={"search": "next"})  # пауза держится: в сеть не ушло
        self.assertEqual(self.client.request.await_count, 2)

    async def test_a_shorter_429_does_not_shorten_the_pause(self):
        self.url = "https://shikimori.io/api/animes"

        async def answer(method, url, **kw):  # два 429 в пути: первый просит 60 с, второй, позже, — 5 с
            if kw["params"]["search"] == "late":
                await asyncio.sleep(0.1)
                return httpx.Response(429, headers={"retry-after": "5"})
            return httpx.Response(429, headers={"retry-after": "60"})
        self.client.request.side_effect = answer
        await asyncio.gather(self.fetch(params={"search": "late"}), self.fetch(params={"search": "early"}),
                             return_exceptions=True)
        self.assertAlmostEqual(http_cache._rate_limited["shikimori.io"] - time.monotonic(), 60, delta=2)  # больший срок

    def test_retry_after_is_seconds_or_a_date_within_an_hour(self):
        date = email.utils.format_datetime(datetime.now(timezone.utc) + timedelta(seconds=90), usegmt=True)
        self.assertAlmostEqual(http_cache._retry_after(date), 90, delta=2)
        cases = {"20": 20, None: http_cache.RATE_LIMIT_WAIT, "soon": http_cache.RATE_LIMIT_WAIT, "0": 1, "86400": 3600}
        self.assertEqual({k: http_cache._retry_after(k) for k in cases}, cases)

    async def test_recovery_after_cooldown(self):
        http_cache._upstream_retry_after["graphql.anilist.co"] = time.monotonic() - 1
        self.assertEqual((await self.fetch())[2], 200)
        self.assertNotIn("graphql.anilist.co", http_cache._upstream_retry_after)

    async def test_missing_title_does_not_trip_circuit(self):
        self.client.request.return_value = httpx.Response(404, json={"error": "missing"})
        self.assertEqual((await self.fetch())[2], 404)
        self.assertNotIn("graphql.anilist.co", http_cache._upstream_retry_after)
        self.mocks[2].assert_not_called()

    async def test_cancelling_one_caller_does_not_cancel_shared_fetch(self):
        gate = asyncio.Event()
        async def delayed(*args, **kwargs):
            await gate.wait()
            return httpx.Response(200, json={"data": []})
        self.client.request.side_effect = delayed
        first = asyncio.create_task(self.fetch())
        second = asyncio.create_task(self.fetch())
        for _ in range(100):  # признак, а не часы: общая выборка у источника — оба вызова уже к ней присоединились
            if self.client.request.await_count:
                break
            await asyncio.sleep(0)
        self.assertEqual(self.client.request.await_count, 1)
        first.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await first
        gate.set()
        self.assertEqual((await second)[2], 200)
        self.client.request.assert_awaited_once()
