"""
Ручные смены списков во всех вкладках (И4r, шаг 3): статус, избранное и удаление из списков после commit шлют запись
тайтла прежним кадром «lists» только вкладкам человека, с activity — вставила ли смена запись в дневник. Кадр уборки
и авто-правил остаётся прежним: activity в нём нет. Без сети и без живой базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import unittest
from unittest.mock import patch

from core.api.sections.lists import entries
from core.functions import realtime
from core.tests.as_events.lib import FakeConn


async def _exists(mal_id: int) -> bool:
    """Тайтл есть в каталоге — без запроса к Jikan."""
    return True


def entry(status: str | None, favorite: bool) -> dict:
    """Запись списка, как её отдаёт fetch_entry: Фрирен."""
    return {"mal_id": 52991, "status": status, "status_source": "manual", "is_favorite": favorite, "title": "Фрирен",
            "poster_url": "", "added_at": "2026-12-23T09:00:00", "updated_at": "2026-12-23T09:10:00"}


class PersonalLists(unittest.TestCase):
    def test_manual_list_changes_reach_own_tabs_with_the_entry_and_activity(self):
        told = []

        def tell(uid: int, items: list[dict], **kw) -> None:
            told.append((uid, items, kw))
        patches = [patch.object(realtime, "lists_changed", side_effect=tell),
                   patch.object(entries, "connect", side_effect=lambda: FakeConn()),
                   patch.object(entries, "mal_id_exists", side_effect=_exists),
                   patch.object(entries, "upsert_status"), patch.object(entries, "remove_entry")]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        # «В планах» вручную: записи не было — после commit в кадре новая запись, дневник получил list_add
        planned, unfaved = entry("planned", False), entry(None, False)
        with patch.object(entries, "fetch_entry", side_effect=[None, planned]), \
                patch.object(entries, "record_event", return_value=True):
            body = entries.ListItemIn(status="planned", title="Фрирен")
            out = asyncio.run(entries.set_status(52991, body, {"id": 1}))
        self.assertEqual(out, planned)
        # Избранное снято второй раз за день (строку дневника не вставило) — запись без статуса и избранного
        with patch.object(entries, "fetch_entry", return_value=unfaved), \
                patch.object(entries, "record_event", return_value=False):
            asyncio.run(entries.set_favorite(52991, entries.FavoriteIn(is_favorite=False), {"id": 1}))
        with patch.object(entries, "record_event", return_value=True):
            self.assertEqual(entries.list_remove(52991, {"id": 1}), {"ok": True})
        gone = {"mal_id": 52991, "status": None, "status_source": None, "is_favorite": False}
        self.assertEqual(told, [(1, [planned], {"activity": True}), (1, [unfaved], {"activity": False}),
                                (1, [gone], {"activity": True})])
        # Хаб: activity в кадре — только когда её передали; кадр уборки (без неё) прежний. Только вкладкам человека
        frames = []

        async def to_people(user_ids: list[int], frame: dict) -> None:
            frames.append((user_ids, frame))
        with patch.object(realtime.hub, "_to_people", new=to_people):
            asyncio.run(realtime.hub.lists_changed(1, [planned], True))
            asyncio.run(realtime.hub.lists_changed(1, [planned]))
        self.assertEqual(frames, [([1], {"type": "lists", "items": [planned], "activity": True}),
                                  ([1], {"type": "lists", "items": [planned]})])


if __name__ == "__main__":
    unittest.main()
