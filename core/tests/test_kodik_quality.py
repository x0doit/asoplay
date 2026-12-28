"""
Качество Kodik по умолчанию (core/modules/player/kodik_quality.py): в ответе /ftor Kodik default — самое высокое
качество из ключей links, прочие ответы идут как есть.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import json
import unittest

from core.modules.player.kodik_quality import _highest_kodik_default

FTOR = "https://kodikplayer.com/ftor"
ANSWER = {"default": 360, "links": {"240": [{"src": "a"}], "360": [{"src": "b"}], "480": [{"src": "c"}],
                                    "720": [{"src": "d"}]}}


class DefaultQuality(unittest.TestCase):
    """default ответа /ftor."""

    def test_highest_default_only_in_kodik_ftor(self):
        """/ftor Kodik: default 360 → 720, ссылки те же, строка остаётся строкой; другой хост, другой путь, не JSON и
        незнакомая кодировка — байт в байт."""
        raw = json.dumps(ANSWER).encode()
        out = json.loads(_highest_kodik_default(raw, "application/json", FTOR))
        self.assertEqual((out["default"], out["links"]), (720, ANSWER["links"]))
        as_text = json.dumps({**ANSWER, "default": "360"}).encode()
        self.assertEqual(json.loads(_highest_kodik_default(as_text, "application/json", FTOR))["default"], "720")
        for url in ("https://example.test/ftor", "https://kodikplayer.com/ftor/x"):
            self.assertEqual(_highest_kodik_default(raw, "application/json", url), raw)
        self.assertEqual(_highest_kodik_default(b"<html></html>", "text/html", FTOR), b"<html></html>")
        self.assertEqual(_highest_kodik_default(raw, "application/json; charset=x-unknown", FTOR), raw)


if __name__ == "__main__":
    unittest.main()
