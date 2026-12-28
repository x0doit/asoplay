"""
«Брошено» и «Отложено» → «Смотрю» (АП-С1): тайтл в «Брошено» — от правила 30 дней или выбранном вручную — и в
«Отложено» возвращается в «Смотрю» (auto) по сигналу самого события плеера — позиция от 10 минут или досмотр серии.
Старая досмотренная серия без такого сигнала в событии статус не меняет. Без сети и без живой базы: запросы отвечает
поддельное соединение.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import patch

from core.api.sections.lists import progress_event
from core.functions import as_events, realtime
from core.tests.as_events.lib import FakeConn

SIGNAL = "SELECT 1 FROM aviev_episode_progress"


def answers(old_signal: bool):
    """Ответ базы: у тайтла есть старая серия с 10 минутами или досмотром — по old_signal; на остальное — пусто."""
    def answer(sql: str, params: tuple) -> tuple[list[tuple], int]:
        if sql.startswith(SIGNAL):
            return ([(1,)] if old_signal else []), 1
        return [], 1
    return answer


def entry(status: str, source: str) -> dict:
    """Запись тайтла в списках."""
    return {"mal_id": 52991, "status": status, "status_source": source, "is_favorite": False}


class DroppedResume(unittest.TestCase):
    def setUp(self):
        self.frames = []
        for p in (patch.object(realtime, "personal_changed"),
                  patch.object(realtime, "lists_changed", side_effect=lambda uid, items: self.frames.append(items)),
                  patch.object(as_events, "wake")):
            p.start()
            self.addCleanup(p.stop)

    def event(self, before: dict, after: dict, seconds: int, *, old_signal: bool = False):
        """Событие плеера: серия 3 длиной 1420 с, позиция seconds; запись в списках до события — before, после —
        after. Ответ ручки, смены статуса и строки дневника списков."""
        statuses, diary = [], []
        with patch.object(progress_event, "connect", return_value=FakeConn(answers(old_signal))), \
                patch.object(progress_event, "upsert_episode_progress", return_value=False), \
                patch.object(progress_event, "fetch_entry", side_effect=[before, after]), \
                patch.object(progress_event, "auto_add_enabled", return_value=True), \
                patch.object(progress_event, "upsert_status", side_effect=lambda *a, **kw: statuses.append(kw)), \
                patch.object(progress_event, "record_event", side_effect=lambda *a, **kw: diary.append(kw)), \
                patch.object(progress_event, "watched_seconds", return_value=0):
            body = progress_event.ProgressEventIn(mal_id=52991, episode_num=3, seconds=seconds, duration=1420)
            reply = progress_event.progress_event(body, {"id": 1})
        return reply, statuses, [row for row in diary if row["kind"].startswith("list_")]

    def test_only_this_event_brings_back_dropped_and_postponed(self):
        watching = entry("watching", "auto")
        for label, before in (("«Брошено» от правила 30 дней", entry("dropped", "auto")),
                              ("«Брошено», выбранное вручную", entry("dropped", "manual")),
                              ("«Отложено»", entry("postponed", "manual"))):
            with self.subTest(f"{label}, событие с 10-й минуты → «Смотрю» (auto)"):
                reply, statuses, diary = self.event(before, watching, 600)
                self.assertEqual(reply, {"applied": ["watching"], "entry": watching})
                self.assertEqual(statuses, [{"status": "watching", "source": "auto", "title": "", "poster_url": ""}])
                self.assertEqual(diary, [{"kind": "list_move", "mal_id": 52991, "meta": "watching:auto"}])
                self.assertEqual(self.frames, [[watching]])
            self.frames.clear()
        with self.subTest("«Брошено» от правила, старая серия досмотрена, событие на 5-й секунде → остаётся"):
            dropped = entry("dropped", "auto")
            reply, statuses, diary = self.event(dropped, dropped, 5, old_signal=True)
            self.assertEqual((reply["applied"], statuses, diary, self.frames), ([], [], [], []))


if __name__ == "__main__":
    unittest.main()
