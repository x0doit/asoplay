"""
Общий список видео тайтла у своего источника (Е6, core/functions/episode_lists.py) через раздел /src/episodes.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Клиент oldyummy подменён: считает запросы видео, а первый держит, пока проверка не отпустит. Часы списка подменены.
Два ключа поиска одного тайтла разом — один запрос к источнику и у каждого свои ключи серий; в пределах TTL — без
запроса, после — новый. Сбой видят все, кто ждал, источнику он засчитан один раз, и ничего не хранится. Круг новых
серий кладёт свой список: следующий /src/episodes отдаёт новую серию без запроса, а ответ людей, начатый до круга,
его не затирает.
"""
import asyncio
import unittest
from unittest.mock import patch

import httpx

from core.api.sections.sources import search
from core.functions import episode_lists, new_episodes_source, source_health, sources

OLD = [{"number": "1"}, {"number": "1"}, {"number": "2"}]
NEW = OLD + [{"number": "3"}]


class Client:
    """Клиент oldyummy: videos считает запросы и отвечает по очереди answers (исключение — бросает); при held первый
    запрос ждёт release."""

    def __init__(self, *answers, held=False):
        self.answers, self.calls, self.held = list(answers), 0, held
        self.entered, self.release = asyncio.Event(), asyncio.Event()

    async def videos(self, anime_id):
        """Видео тайтла 1512: следующий ответ очереди."""
        assert str(anime_id) == "1512", anime_id
        self.calls += 1
        answer = self.answers.pop(0)
        if self.held and self.calls == 1:
            self.entered.set()
            await self.release.wait()
        if isinstance(answer, BaseException):
            raise answer
        return answer


class EpisodeLists(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.clock = [1000.0]
        for target in (patch.object(episode_lists, "now", lambda: self.clock[0]),
                       patch.dict(episode_lists._lists, clear=True), patch.dict(episode_lists._pending, clear=True),
                       patch.dict(new_episodes_source._ids, {21: 1512}, clear=True)):
            target.start()
            self.addCleanup(target.stop)
        source_health._STATES.pop("oldyummy", None)
        self.addCleanup(source_health._STATES.pop, "oldyummy", None)

    def use(self, client):
        """Свой источник oldyummy — этот клиент (прямой маршрут берёт клиента из реестра)."""
        target = patch.dict(sources.NATIVE_SOURCES, {"oldyummy": client})
        target.start()
        self.addCleanup(target.stop)
        return client

    @staticmethod
    def key():
        """Новый ключ результата поиска тайтла 1512 (MAL 21), как его кладёт поиск oldyummy."""
        return sources.put({"type": "anime", "source": "oldyummy", "anime_id": 1512, "title": "Ван-Пис", "mal_id": 21})

    @staticmethod
    async def open(key):
        """/src/episodes у oldyummy: номера серий и их ключи."""
        out = await search.episodes(key=key, source="oldyummy")
        return [e["num"] for e in out], [e["key"] for e in out]

    async def test_one_request_for_everyone_until_the_list_is_old(self):
        client = self.use(Client(OLD, NEW, held=True))
        first = asyncio.create_task(self.open(self.key()))
        await client.entered.wait()
        second = asyncio.create_task(self.open(self.key()))  # другой поиск того же тайтла ждёт тот же запрос
        await asyncio.sleep(0)
        client.release.set()
        (nums_a, keys_a), (nums_b, keys_b) = await asyncio.gather(first, second)
        self.assertEqual((client.calls, nums_a, nums_b), (1, [1, 2], [1, 2]))
        self.assertFalse(set(keys_a) & set(keys_b))  # ключи серий у каждого свои
        self.assertEqual(len(sources.get(keys_a[0])["dubs"]), 2)
        self.clock[0] += episode_lists.TTL - 1
        self.assertEqual(((await self.open(self.key()))[0], client.calls), ([1, 2], 1))
        self.clock[0] += 1  # список стал старше TTL — новый запрос
        self.assertEqual(((await self.open(self.key()))[0], client.calls), ([1, 2, 3], 2))

    async def test_a_failure_reaches_every_waiter_once_and_is_not_kept(self):
        request = httpx.Request("GET", "https://old.yummyani.me/api/anime/1512/videos")
        down = httpx.HTTPStatusError("oldyummy videos: status 503", request=request,
                                     response=httpx.Response(503, request=request))
        client = self.use(Client(down, OLD, held=True))
        waiters = [asyncio.create_task(self.open(self.key())) for _ in range(2)]
        await client.entered.wait()
        await asyncio.sleep(0)
        with self.assertLogs("asoplay", "WARNING") as logs:
            client.release.set()
            failed = await asyncio.gather(*waiters, return_exceptions=True)
        self.assertEqual([(e.status_code, e.detail) for e in failed], [(502, "episodes_failed")] * 2)
        self.assertEqual(len(logs.records), 2)
        self.assertEqual((client.calls, source_health._state("oldyummy").consecutive_failures), (1, 1))
        self.assertEqual(episode_lists._lists, {})
        self.assertEqual(((await self.open(self.key()))[0], client.calls), ([1, 2], 2))  # следующий спросил снова

    async def test_the_round_list_is_shown_and_an_older_answer_does_not_replace_it(self):
        client = self.use(Client(OLD, NEW, held=True))
        people = asyncio.create_task(self.open(self.key()))  # начат в 1000, источник держит ответ
        await client.entered.wait()
        self.clock[0] += 1
        found = await new_episodes_source.latest(21, ("One Piece",))  # круг в 1001: в списке серия 3
        self.assertEqual((found.episode, client.calls), (3, 2))
        client.release.set()
        self.assertEqual((await people)[0], [1, 2])  # люди получили то, что прочли; список круга это не затёрло
        self.clock[0] += 1
        self.assertEqual(((await self.open(self.key()))[0], client.calls), ([1, 2, 3], 2))


if __name__ == "__main__":
    unittest.main()
