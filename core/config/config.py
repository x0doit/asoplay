"""
Настройки AsoPlay в одном месте: файлы конфигурации, рабочие файлы и все переменные окружения.

Автор: Чепела Даниэль Максимович.

Секреты живут только в .env (шаблон — .env.example), подгружает его env.load() при старте приложения. Что читается
один раз при старте, здесь — константы: они считаются при первом импорте модуля, а в приложении это всегда после
env.load(). Что читается при каждом обращении, здесь — функции: значение берётся в момент вызова, как и до переноса
сюда (проверки подменяют такие переменные на ходу). Выражения перенесены дословно: какие значения считаются «да» и
что берётся по умолчанию, у каждой переменной своё, и выравнивать это нельзя — изменилось бы поведение. Чтение
окружения по областям — Anime Social, VPN-мост, блокировка рекламы — в core/config/sections/ (как sections у
соцсети): их имена импортируются сюда и берутся через config.
"""
from __future__ import annotations

import logging
import os
import re
from pathlib import Path
from typing import Any

from core.config import bind
from core.config.env import ROOT
from core.config.sections.adblock import (  # noqa: F401 — имена раздела берут через config
    adblock_allow_hosts, adblock_cache_ttl, adblock_enabled, adblock_filter_urls, adblock_regex_limit,
    adblock_snippet_limit,
)
from core.config.sections.social import (  # noqa: F401 — имена раздела берут через config
    admin_secret, animesocial_site_url, as_api_url, as_ca, as_client_keys, as_login_flag, as_origins,
    as_redirect_uri, token_key,
)
from core.config.sections.vpn import (  # noqa: F401 — имена раздела берут через config
    ss_address, ss_method, ss_password, ss_port, vpn_config_file, vpn_enabled, vpn_scope, vpn_url,
    vpn_watchdog_interval,
)

# ---------- файлы ----------
CONFIG_DIR = ROOT / "core" / "config"
DB_PHP = CONFIG_DIR / "db.php"  # конфиг БД в формате Anime Social; на сервере — файл владельца
ANIMESOCIAL_JSON = CONFIG_DIR / "animesocial.json"  # адреса и медиа Anime Social; на сервере — файл владельца
XRAY_TEMPLATE = CONFIG_DIR / "server" / "xray.template.json"
# Тексты кадров плеера: страница кадра, мост, ошибка, щит, скин Kodik (core/modules/player)
PLAYER_DIR = ROOT / "design" / "EDDAS" / "player"
# Рабочие файлы, вне git: HTTP-кеш, списки adblock, конфиг и журнал запущенного xray
CACHE_DIR = CONFIG_DIR / "cache"
ADBLOCK_CACHE_DIR = CACHE_DIR / "adblock"
IMG_STORE_DIR = CACHE_DIR / "img-store"  # хранилище картинок /proxy/img без AV_IMG_DIR (core/classes/image_store.py)
# Public Suffix List (publicsuffix.org, MPL-2.0): общие суффиксы не берутся строкой списка хостов панели
PUBLIC_SUFFIX_FILE = CONFIG_DIR / "public_suffix_list.dat"
XRAY_RUNTIME = CACHE_DIR / "xray-runtime.json"
XRAY_LOG = CACHE_DIR / "xray.log"
# Старые полные конфиги xray (теперь их задают AV_VPN_URL или AV_VPN_CONFIG) — там же, где были
LEGACY_VPN_FILES = (Path.home() / ".asoplay" / "vpn.json", ROOT / "vpn.txt")

# ---------- сайт (при старте) ----------
SITE_URL = os.environ.get("AV_SITE_URL", "http://127.0.0.1:8787").rstrip("/")
SITE_NAME = os.environ.get("AV_SITE_NAME", "AsoPlay")
AUTHOR_NAME = "Чепела Даниэль Максимович"
AUTHOR_URL = "https://crazydev.pro/"
# Страницы, которым можно ходить в API из браузера: AV_ALLOWED_ORIGINS — свой список через запятую или «*»,
# без него — адреса локальной разработки
_DEV_ORIGINS = [
    "http://127.0.0.1:8000",
    "http://localhost:8000",
    "http://127.0.0.1:5500",
    "http://localhost:5500",
    "http://127.0.0.1:3000",
    "http://localhost:3000",
    "http://127.0.0.1:8787",
    "http://localhost:8787",
]
_allowed = os.environ.get("AV_ALLOWED_ORIGINS", "").strip()
if _allowed == "*":
    ALLOWED_ORIGINS: list[str] = ["*"]
elif _allowed:
    ALLOWED_ORIGINS = [o.strip() for o in _allowed.split(",") if o.strip()]
else:
    ALLOWED_ORIGINS = _DEV_ORIGINS

# ---------- вход и сессии (при старте) ----------
SESSION_TTL_DAYS = int(os.environ.get("AV_SESSION_TTL_DAYS", "30") or 30)
# Сайт на https ставит Secure сам: cookie сессии не уйдёт открытым текстом и при заходе по http.
# Явный AV_COOKIE_SECURE (0 или 1) решает сам; пустое значение — как не заданное.
_COOKIE_SECURE_DEFAULT = "1" if SITE_URL.lower().startswith("https://") else "0"
COOKIE_SECURE = (os.environ.get("AV_COOKIE_SECURE") or _COOKIE_SECURE_DEFAULT) in ("1", "true", "yes", "on")
COOKIE_SAMESITE = os.environ.get("AV_COOKIE_SAMESITE", "lax").lower()

# ---------- плеер (при старте) ----------
PLAYER_MAX_TEXT_REWRITE = int(os.environ.get("AV_PLAYER_PROXY_MAX_TEXT_REWRITE", str(3 * 1024 * 1024)))


# ---------- запуск ----------
def bind_host() -> str:
    """Адрес, на котором слушает сервер; правило одно с родителем — core/config/bind.py."""
    return bind.host()


def bind_port() -> int:
    """Порт сервера; правило одно с родителем — core/config/bind.py."""
    return bind.port()


# ---------- база Anime Social ----------
def _php_defines(path: Path) -> dict[str, str]:
    """define('NAME', 'value') из PHP-конфига соцсети."""
    if not path.is_file():
        return {}
    text = path.read_text(encoding="utf-8")
    return {
        m.group(1): m.group(2)
        for m in re.finditer(
            r'define\s*\(\s*["\']([A-Z_]+)["\']\s*,\s*["\']([^"\']*)["\']\s*\)',
            text,
        )
    }


def db_settings() -> dict[str, Any]:
    """Подключение к БД: db.php, поверх — AV_DB_* (пустой AV_DB_PASS — тоже значение)."""
    php = _php_defines(DB_PHP)
    return {
        "host": os.environ.get("AV_DB_HOST") or php.get("DBHOST", "127.0.0.1"),
        "user": os.environ.get("AV_DB_USER") or php.get("DBUSER", "root"),
        "password": os.environ.get("AV_DB_PASS", php.get("DBPASS", "")),
        "database": os.environ.get("AV_DB_NAME") or php.get("DBNAME", "AnimeSocial"),
        "prefix": os.environ.get("AV_DB_PREFIX") or php.get("DBPREFIX", "Just"),
        "port": int(os.environ.get("AV_DB_PORT", "3306") or 3306),
    }


def register_url_override() -> str:
    """AV_REGISTER_URL — старая настройка: перекрывает страницу регистрации из animesocial.json."""
    return os.environ.get("AV_REGISTER_URL", "").strip()


# ---------- списки ----------
def lists_sweep_at() -> str:
    """AV_LISTS_SWEEP_AT — когда идёт правило 30 дней: UTC «ЧЧ:ММ» (по умолчанию 04:00), off — не по расписанию."""
    return os.environ.get("AV_LISTS_SWEEP_AT", "04:00").strip() or "04:00"


# ---------- каталог Jikan ----------
def jikan_php() -> str:
    """AV_JIKAN_PHP — PHP для встроенного Jikan; пусто — PHP из OSPanel или из PATH."""
    return os.getenv("AV_JIKAN_PHP", "").strip()


def ospanel_dir() -> Path:
    """Папка OSPanel на Windows (переменная OSPanel, иначе C:/OSPanel)."""
    return Path(os.getenv("OSPanel", "C:/OSPanel"))


# ---------- картинки ----------
def img_dir() -> Path:
    """AV_IMG_DIR — папка хранилища картинок /proxy/img (на проде — вне папки сайта); без неё — IMG_STORE_DIR."""
    return Path(os.environ.get("AV_IMG_DIR") or IMG_STORE_DIR)


def img_accel() -> bool:
    """AV_IMG_ACCEL=1 — файл картинки отдаёт nginx по X-Accel-Redirect; без неё — само приложение."""
    return os.environ.get("AV_IMG_ACCEL", "").strip().lower() in {"1", "true", "yes", "on"}


def img_fill() -> bool:
    """AV_IMG_FILL=1 — картинки тайтлов скачиваются в хранилище заранее (на проде); без неё — только при показе."""
    return os.environ.get("AV_IMG_FILL", "").strip().lower() in {"1", "true", "yes", "on"}


# ---------- журнал ----------
def log_http() -> bool:
    """AV_LOG_HTTP=1 — строки «HTTP Request» исходящих запросов в журнале, для отладки. По умолчанию их нет: в адресах
    запросов — id и адреса людей у соцсети, адреса посетителей и подписи в ссылках плеера."""
    return os.environ.get("AV_LOG_HTTP", "").strip().lower() in {"1", "true", "yes", "on"}


def quiet_http_logs() -> None:
    """Логгеры httpx и httpcore — WARNING, с AV_LOG_HTTP — INFO (log_http). Свои строки ошибок с кодом ответа
    as_api и прокси пишут сами. Зовёт core.py сразу после env.load()."""
    level = logging.INFO if log_http() else logging.WARNING
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(level)
