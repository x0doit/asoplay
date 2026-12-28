"""
Отказ заявленным краулерам (З22, core/functions/crawlers.py): правило UA — отказ обоим агентам Meta, Googlebot,
bingbot, YandexBot и HeadlessChrome со ссылкой «+http…»; пропуск браузеров людей, встроенных браузеров, CUBOT, наших
проб на HeadlessChrome, пустого и отсутствующего UA. Каждый маршрут приложения на /src/, /player/, шести путях Kodik,
/proxy/ (кроме /proxy/img) и /shiki/ (З22.1) несёт отказ; краулер получает 403 до обработчика, человек доходит до
проверки параметров. Журнал — строка на имя в час, у «other» — кусок UA до 80 печатных знаков. robots.txt закрывает
эти пути, /season без «/» открыт. Каталог подробнее — test_crawler_refusal_catalog.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import ast
import re
import unittest
from unittest.mock import patch

from fastapi.responses import Response
from fastapi.testclient import TestClient

from core import core as main
from core.functions import crawlers, source_routing as routing, sources
from core.modules import seo
from core.modules.player import fetch as player_fetch

META_AGENT = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 "
              "Safari/537.36 (compatible; meta-externalagent/1.1 "
              "(+https://developers.facebook.com/docs/sharing/webmasters/crawler))")
CRAWLERS = {
    "meta-externalagent": META_AGENT,
    "meta-webindexer": "meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
    "googlebot": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "googlebot phone": ("Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like "
                        "Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; "
                        "+http://www.google.com/bot.html)"),
    "bingbot": "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "yandexbot": "Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)",
}
IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
HEADLESS = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 "
            "Safari/537.36")
PEOPLE = {
    "Chrome": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 "
               "Safari/537.36"),
    "Safari iOS": IPHONE.replace("Mobile/", "Version/17.6 Mobile/") + " Safari/604.1",
    "Firefox": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
    "Samsung": ("Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) "
                "SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36"),
    "Yandex Browser": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                       "Chrome/128.0.0.0 YaBrowser/24.10.0.0 Safari/537.36"),
    "Telegram Android": ("Mozilla/5.0 (Linux; Android 13; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) "
                         "Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 Telegram-Android/11.5.3 (Google Pixel 7; "
                         "Android 13; SDK 33; HIGH)"),
    "Telegram iOS": IPHONE,
    "Instagram": IPHONE + " Instagram 357.0.0.25.101 (iPhone15,2; iOS 17_6; ru_RU; ru; scale=3.00; 1179x2556)",
    "Facebook": IPHONE + " [FBAN/FBIOS;FBAV/485.0.0.40.109;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.6;FBLC/ru_RU]",
    "CUBOT": ("Mozilla/5.0 (Linux; Android 12; CUBOT KINGKONG 7) AppleWebKit/537.36 (KHTML, like Gecko) "
              "Chrome/131.0.0.0 Mobile Safari/537.36"),
    "HeadlessChrome (our probes)": HEADLESS,
}
GUARDED = ("/src/", "/player/", "/season/", "/serial/", "/episode/", "/seria/", "/video/", "/uv/", "/proxy/", "/shiki/")
OPEN = "/proxy/img"  # картинки robots.txt разрешает — отказа нет (З22.1)


def boom(*args, **kwargs):
    raise AssertionError("the request reached a source, a player host or a catalog")


async def stub_fetch(request, *args, **kwargs):
    return Response("stub", media_type="text/plain")


class Rule(unittest.TestCase):
    def test_declared_crawlers_are_refused_by_name(self):
        for label, ua in CRAWLERS.items():
            with self.subTest(label):
                self.assertEqual(crawlers.crawler_name(ua), label.split()[0])

    def test_people_our_probes_and_no_ua_pass(self):
        for label, ua in PEOPLE.items():
            with self.subTest(label):
                self.assertIsNone(crawlers.crawler_name(ua))
        self.assertEqual([crawlers.crawler_name(""), crawlers.crawler_name(None)], [None, None])

    def test_headless_chrome_with_a_link_is_a_declared_crawler(self):
        self.assertEqual(crawlers.crawler_name(HEADLESS + " (+https://example.test/about)"), "other")


def app_routes(routes):
    """Маршруты приложения с итоговыми путями и зависимостями: включённый роутер FastAPI держит целиком
    (_IncludedRouter) — берутся его итоговые маршруты; прочие — как есть."""
    for entry in routes:
        contexts = getattr(entry, "effective_route_contexts", None)
        yield from contexts() if contexts else (entry,)


def guarded_routes():
    """Маршруты на путях GUARDED, кроме OPEN, — из любого роутера приложения."""
    paths = [(str(getattr(r, "path", "")), r) for r in app_routes(main.app.routes)]
    return [r for path, r in paths if path.startswith(GUARDED) and not path.startswith(OPEN)]


class Routes(unittest.TestCase):
    def test_every_guarded_route_carries_the_refusal(self):
        guarded = guarded_routes()
        self.assertGreaterEqual(len(guarded), 25)  # 5 /src, 9 /player, 6 Kodik, 5 каталога (З22.1)
        for route in guarded:
            with self.subTest(route.path):
                self.assertIn(crawlers.refuse, [d.dependency for d in getattr(route, "dependencies", [])])

    def test_every_such_route_answers_a_crawler_with_403(self):
        client = TestClient(main.app)
        with patch.object(player_fetch, "_fetch", boom), patch.object(routing, "source_call", boom), \
                patch.object(sources, "get_extractor", boom), patch("core.classes.http_cache.cached_fetch", boom), \
                patch("core.functions.catalog_ru.search", boom), patch("core.classes.jikan.catalog.fetch", boom):
            for route in guarded_routes():
                path = re.sub(r"\{[^}]+\}", "x", route.path)
                method = "GET" if "GET" in route.methods else sorted(route.methods)[0]
                with self.subTest(f"{method} {path}"):
                    resp = client.request(method, path, headers={"User-Agent": CRAWLERS["bingbot"]})
                    self.assertEqual(resp.status_code, 403)


class Requests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)
        crawlers._logged.clear()
        crawlers._hour_started = None

    def test_a_crawler_gets_403_before_any_handler(self):
        paths = ("/src/search?q=frieren", "/src/videos?key=k&source=yummy_anime",
                 "/player/proxy?url=https://example.test/a", "/player/frame?url=https://example.test/frame",
                 "/season/abc/720p", "/uv/abc")
        with patch.object(player_fetch, "_fetch", boom), patch.object(routing, "source_call", boom), \
                patch.object(sources, "get_extractor", boom), self.assertLogs("asoplay", "INFO"):
            for path in paths:
                with self.subTest(path):
                    resp = self.client.get(path, headers={"User-Agent": META_AGENT})
                    self.assertEqual([resp.status_code, resp.json()], [403, {"detail": "crawler"}])

    def test_people_and_requests_without_a_ua_reach_the_handler(self):
        for label, headers in (("Chrome", {"User-Agent": PEOPLE["Chrome"]}), ("empty", {"User-Agent": ""})):
            with self.subTest(label), patch.object(player_fetch, "_fetch", stub_fetch):
                # без обязательных параметров — 422 проверки; страница Kodik — до (подменённого) запроса: не 403
                self.assertEqual(self.client.get("/src/search", headers=headers).status_code, 422)
                self.assertEqual(self.client.get("/player/proxy", headers=headers).status_code, 422)
                self.assertEqual(self.client.get("/season/abc/720p", headers=headers).text, "stub")
        del self.client.headers["user-agent"]
        self.assertEqual(self.client.get("/src/search").status_code, 422)


class Journal(unittest.TestCase):
    def setUp(self):
        crawlers._logged.clear()
        crawlers._hour_started = None
        self.now = [1000.0]
        clock = patch.object(crawlers, "_clock", lambda: self.now[0])
        clock.start()
        self.addCleanup(clock.stop)

    def note(self, ua, path="/player/proxy"):
        name = crawlers.crawler_name(ua)
        crawlers._note(name, ua, path)

    def test_one_line_a_name_an_hour(self):
        with self.assertLogs("asoplay", "INFO") as logs:
            self.note(META_AGENT)
            self.note(META_AGENT, "/src/search")
            self.note(CRAWLERS["googlebot"])
            self.now[0] += crawlers.HOUR
            self.note(META_AGENT)
        lines = [r.getMessage() for r in logs.records]
        self.assertEqual(len(lines), 3)
        self.assertTrue(lines[0].startswith("crawler refused: meta-externalagent (/player)"), lines[0])
        self.assertEqual(len(crawlers._logged), 1, "the hour started over: one name so far")

    def test_other_carries_a_short_printable_sample_of_the_ua(self):
        forged = "Evil\nfake Привет\x1b[31m (+https://x.test/" + "a" * 200 + ")"
        with self.assertLogs("asoplay", "INFO") as logs:
            self.note(forged, "/season/abc")
        line = logs.records[0].getMessage()
        sample = ast.literal_eval(line.split("UA ", 1)[1].split("; further", 1)[0])
        self.assertTrue(line.startswith("crawler refused: other (kodik)"), line)
        self.assertNotIn("\n", line)
        self.assertLessEqual(len(sample), crawlers.SAMPLE)
        self.assertTrue(all(" " <= ch <= "~" for ch in sample), sample)  # только печатные ASCII


class Robots(unittest.TestCase):
    def test_guarded_paths_are_disallowed_and_season_page_stays_open(self):
        lines = seo.robots().body.decode("utf-8").splitlines()
        for path in GUARDED:
            with self.subTest(path):
                self.assertIn(f"Disallow: {path}", lines)
        self.assertNotIn("Disallow: /season", lines)
        self.assertLess(lines.index("Allow: /"), lines.index("Disallow: /player/"))


if __name__ == "__main__":
    unittest.main()
