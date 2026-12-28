"""
Отказ заявленным краулерам на каталоге (З22.1, core/api/sections/catalog.py): /shiki/anime, /shiki/batch, /shiki/search,
/proxy/jikan и /proxy/anilist — 403 до любого запроса к Shikimori, Jikan и AniList; человек и запрос без UA доходят до
обработчика; /proxy/img (core/api/sections/images.py) — без отказа, краулер получает картинку. В журнале — раздел /proxy
или /shiki. Отказ на всех путях сразу и robots.txt — test_crawler_refusal.py. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from core import core as main
from core.classes import http_cache, image_proxy
from core.classes.jikan import catalog as jikan_catalog
from core.functions import catalog_ru, crawlers
from core.tests.image_proxy.lib import MAL, PNG
from core.tests.test_crawler_refusal import CRAWLERS, META_AGENT, OPEN, PEOPLE, app_routes, boom

CATALOG = (("GET", "/shiki/anime/52991"), ("GET", "/shiki/batch?ids=52991,1535"), ("GET", "/shiki/search?q=фрирен"),
           ("GET", "/proxy/jikan/anime/52991"), ("POST", "/proxy/anilist"))


class Catalog(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)
        del self.client.headers["user-agent"]  # без своего UA клиента: «нет UA» — и правда нет
        self.asked = []
        crawlers._logged.clear()
        crawlers._hour_started = None

    def upstreams(self, cached_fetch, search, jikan):
        """Три дороги каталога наружу — на подмены; память ответов на диске не читается."""
        for target, name, fake in ((http_cache, "cached_fetch", cached_fetch), (catalog_ru, "search", search),
                                   (jikan_catalog, "fetch", jikan), (http_cache, "cache_get", lambda *a: None)):
            self.enterContext(patch.object(target, name, fake))

    def answering(self):
        async def fetch(*args, **kwargs):
            self.asked.append(args[0])
            return b"[]", "application/json", 200

        async def search(*args, **kwargs):
            self.asked.append("search")
            return {"data": []}
        self.upstreams(fetch, search, fetch)

    def ask(self, method, path, ua):
        headers = {} if ua is None else {"User-Agent": ua}
        return self.client.request(method, path, headers=headers, json={} if method == "POST" else None)

    def test_a_crawler_gets_403_before_shikimori_jikan_and_anilist(self):
        self.upstreams(boom, boom, boom)
        for label in ("meta-externalagent", "googlebot", "yandexbot"):
            for method, path in CATALOG:
                with self.subTest(f"{label} {method} {path}"):
                    resp = self.ask(method, path, CRAWLERS[label])
                    self.assertEqual([resp.status_code, resp.json()], [403, {"detail": "crawler"}])

    def test_people_and_requests_without_a_ua_reach_the_handler(self):
        self.answering()
        for label, ua in (("Chrome", PEOPLE["Chrome"]), ("Safari iOS", PEOPLE["Safari iOS"]), ("no UA", None)):
            for method, path in CATALOG:
                with self.subTest(f"{label} {method} {path}"):
                    before = len(self.asked)
                    self.assertEqual(self.ask(method, path, ua).status_code, 200)
                    self.assertEqual(len(self.asked), before + 1, "the handler asked its upstream once")

    def test_images_carry_no_refusal_and_a_crawler_gets_the_picture(self):
        routes = [r for r in app_routes(main.app.routes) if getattr(r, "path", "") == OPEN]
        self.assertEqual(sorted(m for r in routes for m in r.methods), ["GET", "HEAD"])
        for route in routes:
            self.assertNotIn(crawlers.refuse, [d.dependency for d in route.dependencies])

        async def fetch(url, **kwargs):
            return SimpleNamespace(path=None, content=PNG, content_type="image/png", key="")
        self.enterContext(patch.object(image_proxy, "fetch", fetch))
        for method in ("GET", "HEAD"):
            with self.subTest(method):
                resp = self.client.request(method, OPEN, params={"url": MAL}, headers={"User-Agent": META_AGENT})
                self.assertEqual([resp.status_code, resp.headers["content-type"]], [200, "image/png"])

    def test_the_journal_names_the_proxy_and_the_shiki_sections(self):
        self.upstreams(boom, boom, boom)
        with self.assertLogs("asoplay", "INFO") as logs:
            self.ask("GET", "/proxy/jikan/anime/52991", META_AGENT)
            self.ask("GET", "/shiki/batch?ids=1", CRAWLERS["googlebot"])
        lines = [m for m in (r.getMessage() for r in logs.records) if m.startswith("crawler refused")]
        self.assertTrue(lines[0].startswith("crawler refused: meta-externalagent (/proxy)"), lines)
        self.assertTrue(lines[1].startswith("crawler refused: googlebot (/shiki)"), lines)
        families = [crawlers._family(p) for p in ("/src/a", "/player/a", "/proxy/a", "/shiki/a", "/season/a", "/uv/a")]
        self.assertEqual(families, ["/src", "/player", "/proxy", "/shiki", "kodik", "kodik"])


if __name__ == "__main__":
    unittest.main()
