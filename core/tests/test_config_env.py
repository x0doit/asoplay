"""
Проверка: настройки, которые config читает при старте, видят .env.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

core.py первым делом зовёт env.load(), и только потом импортируется config — иначе SITE_URL, COOKIE_SECURE и другие
настройки старта молча взяли бы значения по умолчанию (на проде — адрес разработки и cookie без Secure). Проверка
подставляет временный .env и собирает приложение так же, как python -m core; контроль — импорт config раньше сборки
(он обязан .env не увидеть, иначе проверка ничего не доказывает). Там же — строки «HTTP Request» httpx: по умолчанию
их в журнале нет (в адресах — id людей), с AV_LOG_HTTP=1 в .env — есть.
"""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PROBE = """
import logging, sys
sys.path.insert(0, {root!r})
logging.disable(logging.CRITICAL)
import core.config.env as env
env.ENV_FILE = __import__("pathlib").Path({env_file!r})
if {config_first}:
    from core.config import config
from core import core
from core.config import config
print(config.SITE_NAME, config.COOKIE_SECURE, config.SITE_URL)
"""


class StartSettingsSeeEnvFile(unittest.TestCase):
    def setUp(self):
        folder = tempfile.mkdtemp()
        self.env_file = Path(folder) / ".env"
        self.env_file.write_text("AV_SITE_NAME=CheckName\nAV_COOKIE_SECURE=1\nAV_SITE_URL=https://check.test/\n",
                                 encoding="utf-8")

    def probe(self, config_first: bool) -> str:
        env = {k: v for k, v in os.environ.items() if k not in ("AV_SITE_NAME", "AV_COOKIE_SECURE", "AV_SITE_URL")}
        code = PROBE.format(root=str(ROOT), env_file=str(self.env_file), config_first=config_first)
        out = subprocess.run([sys.executable, "-B", "-c", code], capture_output=True, text=True, env=env, timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr[-2000:])
        return out.stdout.strip().splitlines()[-1]

    def test_the_app_loads_env_before_config(self):
        self.assertEqual(self.probe(config_first=False), "CheckName True https://check.test")

    def test_control_config_imported_too_early_misses_env(self):
        self.assertEqual(self.probe(config_first=True), "AsoPlay False http://127.0.0.1:8787")


HTTP_PROBE = """
import io, logging, sys
sys.path.insert(0, {root!r})
import core.config.env as env
env.ENV_FILE = __import__("pathlib").Path({env_file!r})
import httpx
from core import core
from core.classes import as_api
from core.config import config
caught = io.StringIO()
logging.getLogger().addHandler(logging.StreamHandler(caught))
real, answer = httpx.Client, lambda request: httpx.Response(200, json={{"ok": True, "data": {{"items": []}}}})
httpx.Client = lambda **kw: real(transport=httpx.MockTransport(answer), timeout=kw.get("timeout"))
config.as_api_url, config.as_client_keys = lambda: "https://social.test/api/v2", lambda: ("client", "secret")
as_api.call("GET", "/users?ids=999999901")
print("HTTP Request" in caught.getvalue(), logging.getLogger("httpx").level, logging.getLogger("httpcore").level)
"""


class HttpRequestsStayOutOfTheLog(unittest.TestCase):
    """Адреса исходящих запросов (у соцсети — с id людей) в журнал не идут; AV_LOG_HTTP=1 в .env — идут (отладка).
    Приложение собирается, как python -m core; запрос — через as_api на подменённом транспорте."""

    def logged(self, env_text: str) -> str:
        env_file = Path(tempfile.mkdtemp()) / ".env"
        env_file.write_text(env_text, encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if k != "AV_LOG_HTTP"}
        code = HTTP_PROBE.format(root=str(ROOT), env_file=str(env_file))
        out = subprocess.run([sys.executable, "-B", "-c", code], capture_output=True, text=True, env=env, timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr[-2000:])
        return out.stdout.strip().splitlines()[-1]

    def test_by_default_no_request_line(self):
        self.assertEqual(self.logged(""), "False 30 30")  # WARNING у httpx и httpcore

    def test_the_switch_brings_it_back(self):
        self.assertEqual(self.logged("AV_LOG_HTTP=1\n"), "True 20 20")  # INFO — как было до выключения


COOKIE_PROBE = """
import sys
sys.path.insert(0, {root!r})
from core.config import config
print(config.COOKIE_SECURE)
"""


class CookieSecureFollowsSiteUrl(unittest.TestCase):
    """Сайт на https ставит Secure у cookie сессии сам; явные 0 и 1 решают сами."""

    def secure(self, **values) -> str:
        env = {k: v for k, v in os.environ.items() if k not in ("AV_SITE_URL", "AV_COOKIE_SECURE")}
        env.update(values)
        code = COOKIE_PROBE.format(root=str(ROOT))
        out = subprocess.run([sys.executable, "-B", "-c", code], capture_output=True, text=True, env=env, timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr[-2000:])
        return out.stdout.strip().splitlines()[-1]

    def test_https_site_sets_secure_by_itself(self):
        self.assertEqual(self.secure(AV_SITE_URL="https://check.test"), "True")

    def test_http_site_leaves_it_off(self):
        self.assertEqual(self.secure(AV_SITE_URL="http://127.0.0.1:8787"), "False")
        self.assertEqual(self.secure(), "False")  # адрес по умолчанию — http

    def test_explicit_value_wins_and_empty_means_not_set(self):
        self.assertEqual(self.secure(AV_SITE_URL="https://check.test", AV_COOKIE_SECURE="0"), "False")
        self.assertEqual(self.secure(AV_SITE_URL="http://127.0.0.1:8787", AV_COOKIE_SECURE="1"), "True")
        self.assertEqual(self.secure(AV_SITE_URL="https://check.test", AV_COOKIE_SECURE=""), "True")


if __name__ == "__main__":
    unittest.main()
