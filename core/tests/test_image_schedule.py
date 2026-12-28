"""
Расписание наполнения картинок (core/functions/image_schedule.py): ночное окно и ожидание его; ночь — тайтлы пачками
с баннерами одним запросом (сбой пачки — тайтл спросит сам), после окна ночные тайтлы уходят из очереди; опрос
тайтлов, записанных после прошлого. Без сети и базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from datetime import datetime
from unittest.mock import AsyncMock, patch

from core.functions import image_pace, image_queue, image_schedule, image_titles
from core.tests.test_image_fill import BANNER, MAL, Base

NIGHT = datetime(2026, 11, 17, 1, 0)
DAY = datetime(2026, 11, 17, 12, 0)


class Schedule(Base):
    def test_the_night_window_and_the_wait_for_it(self):
        self.assertEqual([image_schedule.in_window(datetime(2026, 11, 17, h, m)) for h, m in
                          ((0, 29), (0, 30), (4, 59), (5, 0), (12, 0))], [False, True, True, False, False])
        self.assertEqual(image_schedule.to_window(NIGHT), 0.0)
        self.assertEqual(image_schedule.to_window(NIGHT, current=False), 23.5 * 3600)
        self.assertEqual(image_schedule.to_window(DAY), 12.5 * 3600)

    async def test_a_night_takes_titles_in_batches_with_banners_and_leaves_none_behind(self):
        pages = {0: [(1, MAL), (5, MAL + "?5")], 5: [(9, MAL + "?9")], 9: []}
        self.banners.side_effect = [{1: "", 5: BANNER}, image_titles.SourceDown("anilist")]
        clock = iter([NIGHT] * 3 + [DAY] * 10)  # две пачки и пустая страница — ночью, дальше окно кончилось
        with patch.object(image_schedule, "utc_now", lambda: next(clock)), \
                patch.object(image_titles, "missing", lambda after: pages[after]), \
                patch.object(image_pace, "pace", AsyncMock()):
            await image_schedule.night_pass()
        self.assertEqual(self.banners.await_count, 2)
        self.assertEqual(list(image_queue._queue), [])  # окно кончилось — ночные ушли, их возьмёт следующая ночь

    async def test_batch_banners_go_into_the_jobs_and_a_failed_batch_leaves_them_to_ask(self):
        self.banners.side_effect = [{1: "", 5: BANNER}, image_titles.SourceDown("anilist")]
        with patch.object(image_pace, "pace", AsyncMock()):
            await image_schedule._batch([(1, MAL), (5, MAL)])
            await image_schedule._batch([(9, MAL)])
        self.assertEqual([(job.mal_id, job.banner, job.night) for job in image_queue._queue],
                         [(1, "", True), (5, BANNER, True), (9, None, True)])

    async def test_a_poll_takes_titles_written_since_the_last_one(self):
        rows = [(3, MAL, datetime(2026, 11, 17, 12, 1)), (4, MAL + "?4", datetime(2026, 11, 17, 12, 2))]
        with patch.object(image_titles, "changed", lambda since: rows):
            self.assertEqual(await image_schedule.poll_once(DAY), datetime(2026, 11, 17, 12, 2))
        self.assertEqual([(job.mal_id, job.banner, job.night) for job in image_queue._queue],
                         [(3, None, False), (4, None, False)])


if __name__ == "__main__":
    unittest.main()
