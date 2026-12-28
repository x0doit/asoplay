"""
CORS для плееров в песочнице (core/modules/player/cors.py): Origin: null с учётными данными — только /player/proxy и
/player/cvh-api. Предзапрос OPTIONS отвечает сам слой (методы и Max-Age — как в коде, заголовки — из запроса), ответ
маршрута несёт Allow-Origin null, Allow-Credentials и Vary: Origin. Соседний /player/frame, /account/… и /auth/… с
Origin: null разрешения не получают, без Origin: null слой ничего не добавляет. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest

from fastapi.testclient import TestClient

from core import core as main
from core.config import config

NULL = {"Origin": "null"}
ASK = {"Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "range, x-test"}
PLAYER = ("/player/proxy", "/player/cvh-api/v1/videos")
ELSEWHERE = ("/player/frame", "/account/settings", "/auth/me")


def allowed(resp):
    """Что ответ разрешает странице: Allow-Origin, Allow-Credentials и Vary."""
    return [resp.headers.get(k) for k in ("access-control-allow-origin", "access-control-allow-credentials", "vary")]


class PlayerCors(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)

    def test_the_site_does_not_allow_null_or_any_origin_itself(self):
        self.assertFalse({"*", "null"} & set(config.ALLOWED_ORIGINS))  # иначе null открыл бы и CORSMiddleware

    def test_a_preflight_to_the_proxy_and_cvh_api_is_answered_by_the_layer(self):
        for path in PLAYER:
            with self.subTest(path):
                resp = self.client.options(path, headers={**NULL, **ASK})
                self.assertEqual((resp.status_code, resp.text), (200, ""))
                self.assertEqual([resp.headers.get(f"access-control-{k}") for k in (
                    "allow-origin", "allow-methods", "allow-headers", "allow-credentials", "max-age")],
                    ["null", "GET, POST, HEAD, OPTIONS", "range, x-test", "true", "600"])
        bare = self.client.options("/player/proxy", headers=NULL)  # без Access-Control-Request-Headers
        self.assertEqual(bare.headers.get("access-control-allow-headers"), "*")

    def test_an_answer_of_the_proxy_to_null_carries_the_permission(self):
        resp = self.client.get("/player/proxy", headers=NULL)  # без url — 422 маршрута, наружу запроса нет
        self.assertEqual([resp.status_code, *allowed(resp)], [422, "null", "true", "Origin"])

    def test_null_gets_no_permission_anywhere_else(self):
        for path in ELSEWHERE:
            for resp in (self.client.options(path, headers={**NULL, **ASK}), self.client.get(path, headers=NULL)):
                with self.subTest(f"{resp.request.method} {path}"):
                    self.assertNotEqual(resp.headers.get("access-control-allow-origin"), "null")

    def test_without_origin_null_the_layer_adds_nothing(self):
        for label, headers in (("no Origin", {}), ("another Origin", {"Origin": "https://evil.test"})):
            for resp in (self.client.get("/player/proxy", headers=headers),
                         self.client.options("/player/proxy", headers={**ASK, **headers})):
                with self.subTest(f"{label}: {resp.request.method}"):
                    self.assertIsNone(resp.headers.get("access-control-allow-origin"))
        # Не CORS: ни разрешения, ни учётных данных (Vary: Origin CORSMiddleware ставит на всякий ответ сам)
        self.assertEqual(allowed(self.client.get("/player/proxy"))[:2], [None, None])


if __name__ == "__main__":
    unittest.main()
