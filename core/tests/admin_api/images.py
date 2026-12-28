"""
Админ-API: хранилище картинок — сводка (объём, предел, срок, уборка, наполнение) и удаление картинок тайтла
с записью в журнал: постер, баннер и персонажи тайтла и постер MAL в других размерах, скачанный при показе.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/admin_api: вход (core/tests/test_admin_api.py) собирает части по порядку.
"""
from datetime import datetime
from unittest.mock import patch

from core.classes import image_store
from core.functions import image_cleanup, image_fill, image_titles, image_upkeep
from core.tests.admin_api.lib import PanelCase

POSTER = "https://cdn.myanimelist.net/images/anime/1015/138006l.jpg"


class ImageTests(PanelCase):
    answers = {
        "SELECT COUNT(*), COALESCE(SUM(bytes), 0), MIN(shown_at)": [(3, 4096, datetime(2026, 11, 1, 0, 0))],
        "WHERE mal_id = %s": [("p" * 64, "image/jpeg", 1000, POSTER, "poster"),
                              ("c" * 64, "image/jpeg", 50, "https://cdn.myanimelist.net/images/characters/1/2.jpg",
                               "character")],
        "WHERE mal_id IS NULL AND url LIKE": [("s" * 64, "image/webp", 70, POSTER.replace("l.jpg", "t.webp"), "other"),
                                              ("x" * 64, "image/jpeg", 9, POSTER.replace("138006", "1380066"),
                                               "other")],
    }

    def setUp(self):
        super().setUp()
        self.removed = []
        for item in (patch.object(image_upkeep, "remove", lambda rows: self.removed.extend(rows) or len(rows)),
                     patch.object(image_store, "load_total", lambda: 0),
                     patch.object(image_titles, "progress", lambda: {"done": 710, "total": 710}),
                     patch.object(image_fill, "state", lambda: {"state": "idle", "queued": 0, "done": 9, "failed": 1,
                                                                "paused_until": None}),
                     patch.object(image_cleanup, "last", lambda: {"at": 1794000000, "expired": 4, "evicted": 0,
                                                                  "evicted_at": None})):
            item.start()
            self.addCleanup(item.stop)

    def test_the_summary_has_size_limit_age_cleanup_and_fill(self):
        data = self.panel.call("GET", "/api/admin/images").json()["data"]
        self.assertEqual({k: data[k] for k in ("files", "bytes", "limit_bytes", "expire_days", "oldest_shown_at")},
                         {"files": 3, "bytes": 4096, "limit_bytes": 21474836480, "expire_days": 90,
                          "oldest_shown_at": 1793491200})
        self.assertEqual(data["cleanup"], {"at": 1794000000, "expired": 4, "evicted": 0, "evicted_at": None})
        self.assertEqual(data["fill"], {"state": "done", "queued": 0, "done": 9, "failed": 1, "paused_until": None,
                                        "backfill": {"done": 710, "total": 710}})

    def test_deleting_a_title_takes_its_pictures_and_other_sizes_of_its_mal_poster_and_writes_the_journal(self):
        resp = self.panel.call("DELETE", "/api/admin/images/titles/52991", user="7")
        self.assertEqual(resp.json(), {"ok": True, "data": {"mal_id": 52991, "files": 3, "bytes": 1120}})
        self.assertEqual([row[0][0] for row in self.removed], ["p", "c", "s"])  # чужой постер 1380066 не тронут
        (sql, params), = self.cursor.sql("INSERT INTO aviev_admin_audit")
        self.assertEqual(params[:3], (7, "images.title_purge", "title:52991"))
        self.assertEqual(params[3], '{"files": 3, "bytes": 1120}')
        (_, like), = self.cursor.sql("SELECT img_key, type, bytes, url, kind FROM aviev_image_store"
                                     " WHERE mal_id IS NULL")
        self.assertEqual(like, ("https://cdn.myanimelist.net/images/anime/1015/138006%",))

    def test_a_wrong_title_number_is_refused(self):
        resp = self.panel.call("DELETE", "/api/admin/images/titles/0")
        self.assertEqual((resp.status_code, resp.json()["error"]["code"]), (422, "validation_failed"))
        self.assertEqual(self.removed, [])
