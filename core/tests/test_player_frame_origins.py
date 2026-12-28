"""
Кадр плеера и чат серии: перемотку и полный экран кадр принимает только от страницы сайта. Адреса страниц ставит
сервер — сайт, каким его видит браузер, AV_SITE_URL и AV_ALLOWED_ORIGINS (как у живого соединения), без «*» и без
повторов. В кадр они уходят его настройками (core/tests/test_player_library_frame.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from core.config import config
from core.modules.player import headers as player_headers


def _request(host: str, proto: str = "") -> SimpleNamespace:
    """Запрос кадра с заголовками Host и X-Forwarded-Proto."""
    headers = {"host": host, **({"x-forwarded-proto": proto} if proto else {})}
    return SimpleNamespace(headers=headers, url=SimpleNamespace(scheme="http"))


class PageOrigins(unittest.TestCase):
    def test_site_as_the_browser_sees_it_then_site_url_then_allowed_without_star_or_repeats(self):
        with patch.object(config, "SITE_URL", "https://play.example"), \
                patch.object(config, "ALLOWED_ORIGINS", ["*", "https://play.example/", "http://localhost:8787"]):
            got = player_headers._page_origins(_request("play.example", "https"))
        self.assertEqual(got, ["https://play.example", "http://localhost:8787"])

    def test_local_frame_from_localhost_still_accepts_the_127_page(self):
        with patch.object(config, "SITE_URL", "http://127.0.0.1:8787"), \
                patch.object(config, "ALLOWED_ORIGINS", []):
            got = player_headers._page_origins(_request("localhost:8787"))
        self.assertEqual(got, ["http://localhost:8787", "http://127.0.0.1:8787"])

    def test_a_bad_host_header_adds_nothing(self):
        with patch.object(config, "SITE_URL", "https://play.example"), \
                patch.object(config, "ALLOWED_ORIGINS", []):
            got = player_headers._page_origins(_request("evil.example/<x>", "https"))
        self.assertEqual(got, ["https://play.example"])


if __name__ == "__main__":
    unittest.main()
