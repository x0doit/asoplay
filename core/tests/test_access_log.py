"""
Журнал входящих запросов без людей (core/classes/access_log.py). По всем маршрутам приложения: у каждого параметра
пути — решение (человек или нет), маршрут с человеком — с маской, без людей — путь как есть; строка запроса уходит
целиком. Шаблоны скриптов выпуска находят свои строки после фильтра: проверка зрителей (remote_release.sh) — по
uvicorn.access, «WebSocket /ws accepted» (remote_after.sh) — по uvicorn.error, его фильтр не трогает; сами скрипты
вне git — сверка шаблонов с ними там, где они есть. Фильтр ставит core/__main__.py до uvicorn.run, и настройка
журнала uvicorn его не снимает. Строки — через настоящий логгер uvicorn.access тем же вызовом, что у uvicorn (сверено
с его исходником), — после его настройки журнала (dictConfig LOGGING_CONFIG), его обработчиком. Без сети и базы.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import importlib
import inspect
import io
import logging
import logging.config
import re
import unittest
import urllib.parse
from pathlib import Path
from unittest.mock import patch

import uvicorn
from uvicorn.config import LOGGING_CONFIG

from core import __main__ as entry, core
from core.classes import access_log

ROOT = Path(__file__).resolve().parents[2]
PERSON = {"handle": "qa-hidden-person", "peer_id": "999999901", "user_id": "999999901"}
NOT_PERSON = {"comment_id": "7", "episode_num": "3", "file": "site.0123456789ab.css", "genre_id": "1",
              "host": "example.test", "mal_id": "52991", "name": "action", "path": "a/b.js", "report_id": "5",
              "rest": "a/b", "scheme": "https",
              "stub": "52991-frieren", "tail": "lists"}
QUERY = "?q=qa-hidden-person&ids=999999901"
PARAM = re.compile(r"\{(\w+)(?::\w+)?\}")
RELEASE = ROOT / "tools" / "release"  # скрипты выпуска — вне git, есть только на машине выпуска
VIEWERS = '"(GET|POST|PUT) /(player|account/progress|account/lists/progress-event)'  # remote_release.sh: зрители
WS_ACCEPTED = "WebSocket /ws.*accepted"  # remote_after.sh: вкладки после перезапуска (uvicorn.error)


def app_routes(routes, prefix=""):
    """(полный путь, методы) всех маршрутов приложения — через include_router и mount."""
    for route in routes:
        kind = type(route).__name__
        if kind == "_IncludedRouter":
            context = route.include_context
            yield from app_routes(context.included_router.routes, prefix + context.prefix)
        elif kind == "Mount":
            yield from app_routes(getattr(route, "routes", None) or [], prefix + route.path)
        else:
            yield prefix + route.path, sorted(getattr(route, "methods", None) or ["GET"])


def logged(method, path):
    """Строка uvicorn.access о запросе — вызов как у uvicorn, в уже настроенный журнал (его же обработчик)."""
    logging.getLogger("uvicorn.access").info('%s - "%s %s HTTP/%s" %d', "127.0.0.1:50000", method, path, "1.1", 200)


def access_line(method, path):
    """Строка журнала после настоящей настройки uvicorn: dictConfig его LOGGING_CONFIG, как в uvicorn.run (обработчики
    логгера он ставит заново), — и только потом запрос. Вывод — его обработчик access (sys.stdout) и AccessFormatter."""
    out = io.StringIO()
    with patch("sys.stdout", out):
        logging.config.dictConfig(LOGGING_CONFIG)
        logged(method, path)
    return out.getvalue().strip()


class AccessLog(unittest.TestCase):
    def setUp(self):
        access_log.hide_people()
        logger = logging.getLogger("uvicorn.access")
        self.addCleanup(lambda: [logger.removeFilter(f) for f in list(logger.filters)
                                 if isinstance(f, access_log.HidePeople)])

    def test_every_route_parameter_has_a_decision_and_every_person_is_masked(self):
        found = list(app_routes(core.app.routes))
        self.assertGreater(len(found), 100)  # обход видит все маршруты, а не только верхние
        for template, methods in found:
            names = PARAM.findall(template)
            unknown = [n for n in names if n not in PERSON and n not in NOT_PERSON]
            self.assertFalse(unknown, f"нет решения: {unknown} в {template} — человек или нет?")
            path = urllib.parse.quote(PARAM.sub(lambda m: PERSON.get(m.group(1)) or NOT_PERSON[m.group(1)], template))
            line = access_line(methods[0], path + QUERY)
            if path.startswith(access_log.THEME_FILES):  # файл темы с 200 в журнал не идёт
                self.assertEqual(line, "", template)
                continue
            self.assertNotIn("qa-hidden-person", line, template)
            self.assertNotIn("999999901", line, template)
            if set(names) & set(PERSON):  # начало пути — до человека — остаётся
                self.assertIn(f'"{methods[0]} {template.split("{")[0]}', line, template)
            else:
                self.assertIn(f'"{methods[0]} {path} HTTP/1.1" 200', line, template)

    def test_masks(self):
        for path, expected in (("/%40qa/lists?tab=1", "/@…/lists"), ("/@qa", "/@…"),
                               ("/profile/qa/summary", "/profile/…/summary"), ("/profile/qa", "/profile/…"),
                               ("/account/friends/16102/accept", "/account/friends/…/accept"),
                               ("/account/friends/requests?x=1", "/account/friends/requests"),
                               ("/account/friends/title/52991", "/account/friends/title/52991"),
                               ("/account/messages/16102", "/account/messages/…"),
                               ("/api/social/lists/16102", "/api/social/lists/…"),
                               ("/src/search?q=qa", "/src/search")):
            self.assertEqual(access_log.masked(path), expected, path)
        record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, "%s %s", ("a", "/@qa"), None)
        self.assertTrue(access_log.HidePeople().filter(record))
        self.assertEqual(record.args, ("a", "/@qa"))  # запись другого вида — как есть

    def test_theme_files_with_200_and_304_are_not_written_and_their_404_and_500_are(self):
        out = io.StringIO()
        with patch("sys.stdout", out):
            logging.config.dictConfig(LOGGING_CONFIG)
            for path, status in (("/design/EDDAS/js/app.js?v=1", 200), ("/design/EDDAS/css/site.css", 304),
                                 ("/design/EDDAS/js/nosuch.js", 404), ("/design/EDDAS/bundles/site.x.css", 500),
                                 ("/health", 200), ("/@qa", 304)):
                logging.getLogger("uvicorn.access").info('%s - "%s %s HTTP/%s" %d', "127.0.0.1:50000", "GET", path,
                                                         "1.1", status)
        lines = out.getvalue().strip().splitlines()
        self.assertEqual(len(lines), 4, lines)
        for kept in ('"GET /design/EDDAS/js/nosuch.js HTTP/1.1" 404', '"GET /design/EDDAS/bundles/site.x.css HTTP/1.1" 500',
                     '"GET /health HTTP/1.1" 200', '"GET /@… HTTP/1.1" 304'):
            self.assertTrue(any(kept in line for line in lines), kept)

    def test_the_release_scripts_still_find_their_lines(self):
        for method, path in (("GET", "/player/proxy?url=https%3A%2F%2Fcdn.example.test%2Fv.m3u8"),
                             ("PUT", "/account/progress/52991?ep=3"), ("POST", "/account/lists/progress-event")):
            self.assertRegex(access_line(method, path), VIEWERS)
        # «WebSocket /ws … accepted» пишет uvicorn.error — фильтр туда не ставится
        self.assertFalse(any(isinstance(f, access_log.HidePeople) for f in logging.getLogger("uvicorn.error").filters))

    def test_the_release_scripts_use_these_patterns(self):
        if not RELEASE.is_dir():
            self.skipTest("tools/release — вне git: его нет в этой копии")
        self.assertIn(f"grep -cE '{VIEWERS}'", (RELEASE / "remote_release.sh").read_text(encoding="utf-8"))
        self.assertIn(f"grep -c '{WS_ACCEPTED}'", (RELEASE / "remote_after.sh").read_text(encoding="utf-8"))

    def test_main_puts_it_before_uvicorn_and_uvicorn_keeps_it(self):
        logger, lines = logging.getLogger("uvicorn.access"), []
        logger.filters = [f for f in logger.filters if not isinstance(f, access_log.HidePeople)]

        def run(app, **kwargs):  # что делает uvicorn.run до первого запроса: Config — с его настройкой журнала
            out = io.StringIO()
            with patch("sys.stdout", out):
                uvicorn.Config(app, log_level=kwargs.get("log_level"))
                logged("GET", "/%40qa-hidden-person/lists?tab=1")
            lines.append(out.getvalue())
        with patch.object(entry.uvicorn, "run", run):
            entry.main()
        self.assertEqual(len(lines), 1)
        self.assertIn('"GET /@…/lists HTTP/1.1" 200', lines[0])

    def test_uvicorn_logs_the_path_as_the_third_argument(self):
        for name in ("uvicorn.protocols.http.h11_impl", "uvicorn.protocols.http.httptools_impl"):
            try:
                source = inspect.getsource(importlib.import_module(name))
            except ImportError:
                continue
            call = " ".join(source[source.index("access_logger.info("):].split())
            expected = ("""access_logger.info( '%s - "%s %s HTTP/%s" %d', get_client_addr(self.scope),"""
                        """ self.scope["method"], get_path_with_query_string(self.scope),""")
            self.assertTrue(call.startswith(expected), name)


if __name__ == "__main__":
    unittest.main()
