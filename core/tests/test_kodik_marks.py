"""
Своя разметка кнопок Kodik (core/modules/player/kodik_marks.py, жалоба #25): мост несёт её только у документа
Kodik (core/modules/player/rewrite.py, frame.py).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest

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


if __name__ == "__main__":
    unittest.main()
