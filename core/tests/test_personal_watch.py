"""
Свой прогресс во всех вкладках (И4r, шаг 2): кадр «personal» с частью watch — строкой тайтла, как в GET /account/history
(core/functions/watch_feed.py), — только на видимые перемены; «не смотрел» — с activity и прежним кадром «lists»,
«Очистить весь список» — watch_cleared. Без сети и без живой базы: запросы отвечает поддельное соединение.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from datetime import datetime
from unittest.mock import patch

from core.api.sections.account import history as history_route, progress as progress_route
from core.api.sections.lists import progress_event
from core.functions import as_events, realtime
from core.tests.as_events.lib import FakeConn

FEED = "WITH latest_progress AS"
AT = datetime(2026, 12, 23, 9, 0)


def feed_row(seconds: int) -> tuple:
    """Строка ленты «Продолжить просмотр» из базы: Фрирен, серия 3 из 28."""
    return 52991, 3, seconds, 1420, 28, "Фрирен", "", AT


def answers(feeds: list[list[tuple]], diary: list[int]):
    """Ответ базы: лента — по очереди из feeds, число строк дневника — из diary, каталог — 28 серий, вышел."""
    def answer(sql: str, params: tuple) -> tuple[list[tuple], int]:
        if sql.startswith(FEED):
            return feeds.pop(0), 1
        if sql.startswith("SELECT COUNT(*) FROM aviev_activity"):
            return [(diary.pop(0),)], 1
        if sql.startswith("SELECT episodes_total, airing_status FROM aviev_title_pages"):
            return [(28, "Finished Airing")], 1
        return [], 1
    return answer


class PersonalWatch(unittest.TestCase):
    def test_own_progress_frames_carry_the_feed_row_only_on_visible_changes(self):
        told = []
        hub = [patch.object(realtime, "personal_changed", side_effect=lambda uid, part: told.append((uid, part))),
               patch.object(realtime, "lists_changed", side_effect=lambda uid, items: told.append((uid, items))),
               patch.object(as_events, "wake")]
        for p in hub:
            p.start()
            self.addCleanup(p.stop)
        # Плеер раз в 30 с: позиция внутри той же серии — кадра нет; серия впервые досмотрена — кадр со строкой ленты.
        # Тот же запрос ленты стоит и до записи, и перед commit (строка своей транзакции)
        feeds = [[feed_row(400)], [feed_row(430)], [feed_row(430)], [feed_row(1400)]]
        with patch.object(progress_event, "connect", return_value=FakeConn(answers(feeds, []))), \
                patch.object(progress_event, "upsert_episode_progress", side_effect=[False, True]), \
                patch.object(progress_event, "fetch_entry", return_value=None), \
                patch.object(progress_event, "auto_add_enabled", return_value=False), \
                patch.object(progress_event, "record_event", return_value=False), \
                patch.object(progress_event, "watched_seconds", return_value=0):
            for seconds in (430, 1400):
                event = progress_event.ProgressEventIn(mal_id=52991, episode_num=3, seconds=seconds, duration=1420)
                progress_event.progress_event(event, {"id": 1})
        row = {"mal_id": 52991, "last_episode": 3, "episode_seconds": 1400, "episode_duration": 1420,
               "episodes_total": 28, "title": "Фрирен", "poster_url": "", "updated_at": "2026-12-23T09:00:00"}
        self.assertEqual(told, [(1, {"what": "watch", "mal_id": 52991, "history": row, "activity": False})])
        # «Не смотрел» последней серии с прогрессом: тайтла в ленте больше нет, из дневника стёрты строки, авто-статус
        # «Смотрю» снят — запись списка ушла (кадр «lists» без статуса); затем «Очистить весь список»
        told.clear()
        listed = {"status": "watching", "status_source": "auto", "is_favorite": False}
        with patch.object(progress_route, "connect", return_value=FakeConn(answers([[]], [3, 1]))), \
                patch.object(progress_route, "history_row_for_title", return_value={"episodes_total": 28}), \
                patch.object(progress_route, "fetch_entry", return_value=listed), \
                patch.object(progress_route, "resync_watch_history_from_latest_progress", return_value=None), \
                patch.object(progress_route, "adjust_auto_list_status_after_unwatch", return_value=None), \
                patch.object(progress_route, "progress_rows_for_title", return_value=[]):
            progress_route.progress_unwatch_episode(52991, 3, {"id": 1})
        with patch.object(history_route, "connect", return_value=FakeConn()):
            history_route.history_clear_all({"id": 1})
        gone = {"mal_id": 52991, "status": None, "status_source": None, "is_favorite": False}
        self.assertEqual(told, [(1, {"what": "watch", "mal_id": 52991, "history": None, "activity": True}),
                                (1, [gone]), (1, {"what": "watch_cleared", "activity": False})])


if __name__ == "__main__":
    unittest.main()
