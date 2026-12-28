"""
Наполнение хранилища картинок заранее (core/functions/image_fill.py, image_pace.py, image_schedule.py): отметка
«наполнен» — только когда ответили AniList и каталог и прошли все картинки тайтла; окончательный отказ картинки тайтл
не держит; отказ источника — пауза на час, сетевые сбои — повтор и пауза после трёх; работник переживает любую
ошибку; 403 — окончательно для адреса, пауза хоста — 429 или 403 с трёх адресов; предел собственных попыток
тайтла; скрытый и картинка без файла; состояние для панели. Расписание — test_image_schedule.py. Без сети и базы:
каталог, AniList, закачка и отметки подменены.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import collections
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from core.classes import image_proxy, image_store
from core.functions import image_fill, image_pace, image_queue, image_titles, image_upkeep
from core.functions import site_settings
from core.functions.image_queue import Job

MAL = "https://cdn.myanimelist.net/images/anime/1/1l.jpg"
PERSON = "https://cdn.myanimelist.net/images/characters/1/2.jpg"
BANNER = "https://s4.anilist.co/file/anilistcdn/media/anime/banner/1.jpg"


class Base(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.fetched, self.tagged, self.marked = [], [], []
        self.answers = {}  # адрес → исключение закачки

        async def fetch(url, **kw):
            self.fetched.append((url, kw["mal_id"], kw["kind"]))
            if url in self.answers:
                raise self.answers[url]
            return image_store.Stored(Path("k.jpg"), "image/jpeg", "k")
        self.banners = AsyncMock(return_value={5: BANNER})
        self.people = AsyncMock(return_value=[PERSON])
        for item in (patch.object(image_queue, "_queue", collections.deque()),
                     patch.object(image_queue, "_titles", set()),
                     patch.object(image_queue, "_wake", asyncio.Event()), patch.object(image_fill, "_state", [""]),
                     patch.object(image_fill, "counters", {"done": 0, "failed": 0}),
                     patch.object(image_pace, "_paused", {}), patch.object(image_pace, "_fails", {}),
                     patch.object(image_pace, "_refusals", {}),
                     patch.object(image_fill, "pace", AsyncMock()),
                     patch.object(image_upkeep, "announce", lambda **kw: None),
                     patch.object(site_settings, "state", site_settings._State()),
                     patch.object(image_proxy, "fetch", fetch), patch.object(image_store, "find", lambda key: None),
                     patch.object(image_store, "tag", lambda *args: self.tagged.append(args)),
                     patch.object(image_titles, "banners", self.banners),
                     patch.object(image_titles, "characters", self.people),
                     patch.object(image_titles, "mark", lambda *args: self.marked.append(args))):
            item.start()
            self.addCleanup(item.stop)


class Title(Base):
    async def test_a_title_is_marked_only_after_its_banner_characters_and_every_picture(self):
        await image_fill._title(Job(5, MAL))
        self.banners.assert_awaited_once_with([5])
        self.assertEqual(self.fetched, [(MAL, 5, "poster"), (BANNER, 5, "banner"), (PERSON, 5, "character")])
        self.assertEqual((self.marked, image_fill.counters["done"]), ([(5, MAL)], 1))

    async def test_a_known_banner_is_not_asked_and_pictures_that_cannot_be_had_still_finish_the_title(self):
        self.people.return_value = []
        self.answers[MAL] = image_proxy.Failed(502, "img upstream status", upstream=404)
        await image_fill._title(Job(6, MAL, ""))
        await image_fill._title(Job(7, "https://cdn.myanimelist.net:x/a.jpg", ""))  # кривой адрес — окончательно
        self.banners.assert_not_awaited()
        self.assertEqual(self.marked, [(6, MAL), (7, "https://cdn.myanimelist.net:x/a.jpg")])

    async def test_a_source_refusal_pauses_it_for_an_hour_and_the_title_waits_unmarked(self):
        self.banners.side_effect = image_titles.SourceDown("anilist", refused=True)
        with self.assertRaises(image_pace.Wait) as wait, self.assertLogs("asoplay.images", "WARNING"):
            await image_fill._title(Job(5, MAL))
        self.assertGreater(wait.exception.until, time.time() + image_pace.PAUSE - 5)
        self.assertTrue(image_pace.paused(image_pace.ANILIST))
        with self.assertRaises(image_pace.Wait):
            await image_fill._title(Job(8, MAL))  # пока пауза — к AniList не ходим
        self.banners.assert_awaited_once()
        self.assertEqual((self.marked, self.fetched), ([], []))

    async def test_network_failures_retry_soon_and_pause_the_source_after_three(self):
        self.people.side_effect = image_titles.SourceDown("catalog")
        waits = []
        with self.assertLogs("asoplay.images", "WARNING"):
            for _ in range(image_pace.NET_FAILS):
                with self.assertRaises(image_pace.Wait) as wait:
                    await image_fill._title(Job(5, MAL, ""))
                waits.append(wait.exception.until - time.time())
        self.assertTrue(all(abs(w - image_pace.RETRY) < 5 for w in waits[:-1]))
        self.assertGreater(waits[-1], image_pace.PAUSE - 5)
        self.assertEqual(self.marked, [])

    async def test_a_rate_limit_pauses_the_host_and_a_stored_picture_is_only_tagged(self):
        found = image_store.Stored(None, "image/jpeg", "abc")
        with patch.object(image_store, "find", lambda key: found):
            await image_fill._title(Job(5, MAL, ""))
        self.assertEqual((self.fetched, self.tagged[0]), ([], ("abc", 5, "poster")))
        self.answers[PERSON] = image_proxy.Failed(502, "img upstream status", upstream=429)
        with self.assertRaises(image_pace.Wait), self.assertLogs("asoplay.images", "WARNING"):
            await image_fill._title(Job(6, MAL, ""))
        self.assertTrue(image_pace.paused("cdn.myanimelist.net"))
        self.assertEqual(self.marked, [(5, MAL)])

    async def test_a_403_is_final_for_its_address_and_three_different_ones_pause_the_host(self):
        self.people.return_value = []
        for n in (1, 2):
            self.answers[f"{MAL}?{n}"] = image_proxy.Failed(502, "img upstream status", upstream=403)
            await image_fill._title(Job(n, f"{MAL}?{n}", ""))
        self.assertEqual([mal_id for mal_id, _ in self.marked], [1, 2])  # тайтл без этой картинки — готов
        self.assertFalse(image_pace.paused("cdn.myanimelist.net"))
        self.answers[MAL + "?3"] = image_proxy.Failed(502, "img upstream status", upstream=403)
        skip = set()
        with self.assertLogs("asoplay.images", "WARNING"), self.assertRaises(image_pace.Wait) as third:
            await image_fill._title(Job(3, MAL + "?3", ""), skip)
        self.assertTrue(image_pace.paused("cdn.myanimelist.net"))  # три разных адреса подряд — хост закрыл нас
        self.assertTrue(third.exception.own)  # пауза встала на этом тайтле — его попытка
        self.assertEqual((skip, len(self.marked)), ({MAL + "?3"}, 2))
        with self.assertRaises(image_pace.Wait) as wait:
            await image_fill._title(Job(4, MAL + "?4", ""))
        self.assertFalse(wait.exception.own)  # ждёт паузы хоста — это не его сбой

    async def test_a_retry_skips_the_title_s_final_refusals_and_any_answer_clears_the_403_count(self):
        self.people.return_value = [PERSON]
        await image_fill._title(Job(5, MAL, "", skip=frozenset({MAL})))
        self.assertEqual([url for url, *_ in self.fetched], [PERSON])  # отказанный постер второй раз не качается
        for n, status in enumerate((403, 404, 403, 404, 403)):
            self.answers[url := f"{PERSON}?{n}"] = image_proxy.Failed(502, "img upstream status", upstream=status)
            self.people.return_value = [url]
            await image_fill._title(Job(10 + n, MAL, "", skip=frozenset({MAL})))
        self.assertFalse(image_pace.paused("cdn.myanimelist.net"))  # 404 — тоже ответ хоста: счёт 403 с нуля

    async def test_a_picture_without_a_file_is_not_counted_as_fetched(self):
        async def no_file(url, **kw):
            return image_store.Stored(None, "image/jpeg", "k", b"\xff\xd8\xff")
        with patch.object(image_proxy, "fetch", no_file), self.assertRaises(image_pace.Wait) as wait:
            await image_fill._title(Job(5, MAL, ""))
        self.assertTrue(wait.exception.own)
        self.assertEqual(self.marked, [])

    async def test_a_title_hidden_while_it_waited_is_left_alone(self):
        site_settings.state.flags = site_settings.Flags(hidden=frozenset({5}))
        await image_fill._title(Job(5, MAL))
        self.assertEqual((self.fetched, self.marked), ([], []))
        self.banners.assert_not_awaited()


class Queue(Base):
    async def test_the_worker_survives_a_failing_title_and_puts_a_waiting_one_back(self):
        calls = []

        async def title(job, skip=None):
            calls.append(job.mal_id)
            if job.mal_id == 1:
                raise RuntimeError("broken")
            if job.mal_id == 2 and calls.count(2) == 1:
                raise image_pace.Wait(time.time() + 3600)
        with patch.object(image_fill, "_title", title), self.assertLogs("asoplay.images", "ERROR"):
            for mal_id in (1, 2, 3):
                image_queue.add(Job(mal_id, MAL))
            image_fill.start()
            for _ in range(100):  # признак, а не часы: работник взял все три работы (ни take, ни _title тут не ждут)
                if calls == [1, 2, 3]:
                    break
                await asyncio.sleep(0)
            self.assertEqual(calls, [1, 2, 3])
            self.assertFalse(image_fill._worker_task.done())
            await image_fill.stop()
        self.assertEqual(calls, [1, 2, 3])
        self.assertEqual(([job.mal_id for job in image_queue._queue], image_queue._titles), ([2], {2}))
        self.assertEqual(image_fill.counters["failed"], 1)

    def test_a_title_gives_up_after_three_own_failures_but_not_for_paused_sources(self):
        job = Job(5, MAL)
        image_queue._titles.add(5)  # в работе
        image_fill._again(job, image_pace.Wait(time.time() + 1))  # пауза источника — не попытка
        image_fill._again(job._replace(tries=1), image_pace.Wait(time.time() + 1, own=True))
        tries = [job.tries for job in image_queue._queue]
        self.assertEqual(tries, [0, 2])
        later = image_queue._queue[-1].after - time.time()
        self.assertGreater(later, image_pace.RETRY - 5)  # виновник после паузы — не первым
        image_queue._queue.clear()
        with self.assertLogs("asoplay.images", "WARNING"):
            image_fill._again(job._replace(tries=2), image_pace.Wait(time.time() + 1, own=True))
        self.assertEqual((list(image_queue._queue), image_queue._titles, image_fill.counters["failed"]), ([], set(), 1))

    def test_state_for_the_panel_and_the_end_of_the_night(self):
        self.assertEqual(image_fill.state()["state"], "off")
        with patch.object(image_fill, "_worker_task", object()):
            self.assertEqual(image_fill.state()["state"], "idle")
            image_queue.add(Job(1, MAL, after=time.time() + 600))
            self.assertEqual(image_fill.state()["state"], "paused")
            image_queue.add(Job(2, MAL, night=True))
            self.assertFalse(image_queue.add(Job(2, MAL)))  # уже в очереди
            self.assertEqual((image_fill.state()["state"], image_queue.queued()), ("running", 2))
            self.assertEqual(image_queue.drop_night(), 1)
            self.assertEqual(([job.mal_id for job in image_queue._queue], image_queue._titles), ([1], {1}))


if __name__ == "__main__":
    unittest.main()
