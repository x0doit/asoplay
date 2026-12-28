"""
Своя разметка кнопок Kodik (core/modules/player/kodik_marks.py, жалоба #25): мост несёт её только у документа
Kodik (core/modules/player/rewrite.py, frame.py); отрезки без вида find отдаёт только с флагом skips — для нашей
кнопки «Пропустить» у Kodik в нашем кадре (kodik_own.py, решение (Б) 25.12).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest

from core.modules.player import kodik_marks
from core.modules.player.rewrite import _rewrite_html

DOC = '<html><head><title>k</title></head><body><script>var b = parseSkipButton("@", "anime");</script></body></html>'
KODIK = "https://kodikplayer.com/seria/1/abc/720p"


class Bridge(unittest.TestCase):
    """Мост документа Kodik и прочих документов."""

    def test_bridge_carries_marks_only_for_kodik(self):
        """Мост документа Kodik несёт его разметку; без вызова и у прочих документов — null."""
        page = _rewrite_html(DOC.replace("@", "0:42-2:14,22:22-24:10"), KODIK)
        self.assertIn('const marks = {"own":true,"opening":[42,134],"ending":[1342,1450]};', page)
        self.assertIn("const marks = null;", _rewrite_html(DOC.replace("@", ""), KODIK))
        other = _rewrite_html(DOC.replace("@", "0:42-2:14,22:22-24:10"), "https://example.test/player")
        self.assertIn("const marks = null;", other)
        self.assertNotIn('"own":true', other)


class Find(unittest.TestCase):
    """Отрезки без вида — только с флагом skips."""

    def test_unnamed_segments_only_with_the_flag(self):
        """Вид 61323 с.5: первый отрезок после 180 с — без вида, второй из ровно двух с 1344 с — эндинг; без флага
        ключа skips нет. Три отрезка без названий — ни опенинга, ни эндинга, все три в skips."""
        ep5 = DOC.replace("@", "03:25-04:56,22:24-25:56")
        self.assertEqual(kodik_marks.find(ep5, skips=True),
                         {"own": True, "opening": None, "ending": [1344, 1556], "skips": [[205, 296]]})
        self.assertEqual(kodik_marks.find(ep5), {"own": True, "opening": None, "ending": [1344, 1556]})
        three = DOC.replace("@", "03:25-04:56,05:53-07:10,22:24-25:56")
        self.assertEqual(kodik_marks.find(three, skips=True), {"own": True, "opening": None, "ending": None,
                                                               "skips": [[205, 296], [353, 430], [1344, 1556]]})


if __name__ == "__main__":
    unittest.main()
