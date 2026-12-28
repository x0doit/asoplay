"""
Ход выборки: картинка из хранилища отдаётся без запроса наверх; одна закачка на одинаковые адреса, и первый
ожидающий, отвалившись, её не останавливает; предел промахов на посетителя — 429, а то, что уже лежит, — как обычно.
Доли мест — в limits.py, само хранилище — в core/tests/test_image_store.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/image_proxy: вход (core/tests/test_image_proxy.py) собирает части по порядку.
"""
import asyncio
from unittest.mock import patch

import httpx

from core.api.sections import images
from core.classes import image_proxy, image_store
from core.functions import image_upkeep, rate_limit
from core.tests.image_proxy.lib import MAL, PNG, ProxyCase, image, stored_files
from core.tests.thread_waits import WAIT


class Gate:
    """Хост, который отвечает только по команде; запросы записываются."""

    def __init__(self, body=PNG):
        self.open, self.seen, self.body = asyncio.Event(), [], body

    async def __call__(self, req):
        self.seen.append(str(req.url))
        await self.open.wait()
        return image(self.body)


class Joins:
    """asyncio для image_proxy: shield записан — запрос ждёт общую выборку; create_task — кто её начал."""

    def __init__(self):
        self.shields, self.starter = 0, None

    def __getattr__(self, name):
        return getattr(asyncio, name)

    def shield(self, aw):
        self.shields += 1
        return asyncio.shield(aw)

    def create_task(self, coro):
        self.starter = asyncio.current_task()
        return asyncio.create_task(coro)


class Flow(ProxyCase):
    async def slow_host(self, body=PNG) -> Gate:
        """Прямой путь — хост, который отвечает по команде."""
        gate = Gate(body)
        await self.clients["direct"].aclose()
        self.clients["direct"] = httpx.AsyncClient(transport=httpx.MockTransport(gate))
        return gate

    async def test_a_stored_picture_comes_without_a_request_and_every_answer_marks_it_shown(self):
        self.direct.answers[MAL] = image
        first, second = await self.get(), await self.get()
        self.assertEqual((first.body, second.body), (PNG, PNG))
        self.assertEqual(self.direct.seen, [MAL])
        key = image_store.key_of(image_proxy.canonical(MAL))
        self.assertEqual(image_upkeep._shown, {key})
        self.assertEqual([path.name for path in stored_files(self.cache)], [f"{key}.png"])

    async def test_one_fetch_for_everyone_and_the_first_waiter_dropping_out_does_not_stop_it(self):
        gate, joins = await self.slow_host(), Joins()
        with patch.object(image_proxy, "asyncio", joins):
            waiting = [asyncio.create_task(self.get()) for _ in range(5)]
            loop = asyncio.get_running_loop()
            deadline = loop.time() + WAIT  # признак, а не часы (З19.3): все пятеро ждут одну выборку, она у хоста
            while not (joins.shields == 5 and gate.seen == [MAL]):
                self.assertLess(loop.time(), deadline, f"joined {joins.shields} of 5, upstream {gate.seen}")
                await asyncio.sleep(0.01)
            joins.starter.cancel()  # отваливается начавший выборку, кто бы из пятерых им ни был
            gate.open.set()
            rest = [task for task in waiting if task is not joins.starter]
            self.assertEqual([r.body for r in await asyncio.gather(*rest)], [PNG] * 4)
        self.assertTrue(joins.starter.cancelled())
        self.assertEqual((gate.seen, image_proxy._pending), ([MAL], {}))
        self.assertEqual(len(stored_files(self.cache)), 1)

    async def test_a_visitor_out_of_misses_gets_429_but_stored_pictures_still_come(self):
        with patch.object(images, "_IMG_MISSES", rate_limit.SlidingWindow(limit=2, window=60)):
            for n in (1, 2):
                self.direct.answers[MAL + f"?{n}"] = image
                self.assertEqual((await self.get(MAL + f"?{n}")).status_code, 200)
            self.direct.answers[MAL + "?3"] = image
            busy = await self.get(MAL + "?3")
            self.assertEqual(busy.status_code, 429)
            self.assertTrue(0 < int(busy.headers["Retry-After"]) <= 60)
            self.assertEqual(busy.headers["Cache-Control"], "no-store")
            self.assertEqual((await self.get(MAL + "?1")).status_code, 200)  # лежит — не промах
            self.assertEqual((await self.get(MAL + "?3", ip="198.51.100.9")).status_code, 200)  # другой посетитель
