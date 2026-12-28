"""
Страницы ошибок для браузера (core/api/http.py и core/modules/error_pages.py). Неизвестный адрес на запрос страницы —
тёмная оболочка «Страница не найдена» с 404 и noindex; fetch, HEAD, /api/… и собственные 404 маршрутов — прежний
JSON; Vary: Accept — у обоих ответов на неизвестный адрес. Непойманный сбой на запрос страницы — тёмная страница 500
без текста исключения, трассы и скриптов, остальным — прежний текст.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from core import core as main
from core.modules import catalog_markup

PAGE = {"Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"}
FETCH = {"Accept": "*/*"}
UNKNOWN = "/p19-no-such-page"
SECRET = "p19-failure-text"


def vary(response) -> list[str]:
    """Значения Vary ответа: к нашему Accept слой CORS дописывает свой Origin."""
    return [part.strip() for part in response.headers.get("vary", "").split(",") if part.strip()]


class ErrorPagesTests(unittest.TestCase):
    """Ответы на неизвестный адрес и на непойманный сбой."""

    @classmethod
    def setUpClass(cls):
        """Клиент всего приложения; непойманный сбой — ответом, а не исключением в тесте."""
        cls.client = TestClient(main.app, raise_server_exceptions=False)

    def test_unknown_page(self):
        """Неизвестный адрес, GET с text/html — 404, оболочка «Страница не найдена», тёмная разметка, noindex."""
        r = self.client.get(UNKNOWN, headers=PAGE)
        self.assertEqual(r.status_code, 404)
        self.assertTrue(r.headers["content-type"].startswith("text/html"))
        self.assertIn("<title>Страница не найдена", r.text)
        self.assertIn('<html lang="ru" data-theme="dark">', r.text)
        self.assertIn('content="noindex, follow"', r.text)
        self.assertEqual(r.headers.get("x-robots-tag"), "noindex")
        self.assertIn("Accept", vary(r))

    def test_unknown_fetch(self):
        """Тот же адрес с Accept */* — прежний JSON, Accept в Vary."""
        r = self.client.get(UNKNOWN, headers=FETCH)
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.json(), {"detail": "Not Found"})
        self.assertIn("Accept", vary(r))

    def test_unknown_head(self):
        """HEAD с text/html — 404 не страницей."""
        r = self.client.head(UNKNOWN, headers=PAGE)
        self.assertEqual(r.status_code, 404)
        self.assertFalse(r.headers["content-type"].startswith("text/html"))

    def test_api_unchanged(self):
        """/api/… с text/html — прежний JSON, Accept в Vary не добавлен."""
        r = self.client.get("/api/p19-no-such-method", headers=PAGE)
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.json(), {"detail": "Not Found"})
        self.assertNotIn("Accept", vary(r))

    def test_route_own_404(self):
        """Собственный 404 маршрута (/anime/abc) с text/html — прежний JSON."""
        r = self.client.get("/anime/abc", headers=PAGE)
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.json(), {"detail": "bad anime path"})

    def test_nginx_error_page(self):
        """/404.html с text/html (так к приложению приходит error_page nginx) — оболочка «Страница не найдена»."""
        r = self.client.get("/404.html", headers=PAGE)
        self.assertEqual(r.status_code, 404)
        self.assertIn("<title>Страница не найдена", r.text)

    def test_server_error_page(self):
        """Сбой на «/» с text/html — тёмная страница 500 без текста исключения, трассы и скриптов."""
        with patch.object(catalog_markup, "home", AsyncMock(side_effect=RuntimeError(SECRET))):
            r = self.client.get("/", headers=PAGE)
        self.assertEqual(r.status_code, 500)
        self.assertTrue(r.headers["content-type"].startswith("text/html"))
        self.assertIn("<h1>Ошибка сервера</h1>", r.text)
        self.assertEqual(r.headers.get("cache-control"), "no-store")
        for leak in (SECRET, "Traceback", "RuntimeError", "<script"):
            self.assertNotIn(leak, r.text)

    def test_server_error_text(self):
        """Тот же сбой с Accept */* — прежний текст «Internal Server Error»."""
        with patch.object(catalog_markup, "home", AsyncMock(side_effect=RuntimeError(SECRET))):
            r = self.client.get("/", headers=FETCH)
        self.assertEqual(r.status_code, 500)
        self.assertEqual(r.text, "Internal Server Error")


if __name__ == "__main__":
    unittest.main()
