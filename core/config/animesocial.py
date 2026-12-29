"""
Адреса и картинки Anime Social: ссылки на вход, регистрацию, восстановление и профиль, аватары, обложки и фоны.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Читает core/config/animesocial.json один раз, накладывает переменные окружения (AV_ANIMESOCIAL_SITE_URL важнее
файла) и собирает адреса для всего, что ссылается на соцсеть:
    - ссылки на регистрацию, вход, восстановление и профиль;
    - аватары (50, 100 и полный размер);
    - обложка и фон (fon) профиля;
    - картинка «нет аватара».
Тот же конфиг уходит фронтенду через /auth/config, так что адреса Anime Social задаются ровно в одном месте.
"""
from __future__ import annotations

import json
import logging
from functools import lru_cache
from typing import Any

from core.config import config

log = logging.getLogger("asoplay.animesocial_config")
ABUSE_EMAIL = "abuse@animesocial.online"  # почта для правообладателей (/copyright), если в файле её нет


def _load_raw() -> dict[str, Any]:
    """animesocial.json как есть; нет файла — зашитые значения по умолчанию, файл не читается — пустой словарь."""
    if not config.ANIMESOCIAL_JSON.is_file():
        log.warning("animesocial.json missing — using hard-coded fallback")
        return {
            "site_name": "AnimeSocial",
            "site_url": "https://animesocial.online",
            "paths": {
                "home": "/", "login": "/login", "register": "/register",
                "recover": "/recover", "profile": "/profile{user_id}",
                "privacy": "/privacy", "rules": "/rules", "terms": "/terms", "contacts": "/contacts",
            },
            "uploads": {
                "avatar_small":  "/uploads/accounts/{user_id}/photo/50_{photo}",
                "avatar_medium": "/uploads/accounts/{user_id}/photo/100_{photo}",
                "avatar_full":   "/uploads/accounts/{user_id}/photo/{photo}",
                "cover":         "/uploads/accounts/{user_id}/cover/{cover}",
                "fon":           "/uploads/accounts/{user_id}/fon/{fon}",
            },
            "fallbacks": {"avatar": "/img/noava.png"},
        }
    try:
        return json.loads(config.ANIMESOCIAL_JSON.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        log.error("animesocial.json unreadable: %s", exc)
        return {}


@lru_cache(maxsize=1)
def get_config() -> dict[str, Any]:
    """Merged config: animesocial.json + env overrides. Cached for the
    process lifetime; restart the server to pick up file edits."""
    raw = _load_raw()

    site_url = config.animesocial_site_url()
    if site_url:
        raw["site_url"] = site_url
    raw["site_url"] = raw.get("site_url", "").rstrip("/")

    raw.setdefault("site_name", "AnimeSocial")
    raw.setdefault("paths", {})
    # Страницы сети для подвала и страниц сайта (core/modules/site_pages.py): на проде animesocial.json — файл
    # владельца, выкладка его не везёт; без этих ключей ссылки вели бы на главную сети. Файл главнее
    for key in ("privacy", "rules", "terms", "contacts"):
        raw["paths"].setdefault(key, "/" + key)
    email = raw.get("abuse_email")  # почта для правообладателей: файл главнее, нет или пусто — по умолчанию
    raw["abuse_email"] = email.strip() if isinstance(email, str) and email.strip() else ABUSE_EMAIL
    raw.setdefault("uploads", {})
    raw.setdefault("fallbacks", {"avatar": "/img/noava.png"})
    return raw


def site_url() -> str:
    """Адрес сайта Anime Social без косой черты в конце."""
    return get_config()["site_url"]


def absolute(path: str) -> str:
    """Join `path` (like '/foo') with site_url. Already-absolute URLs pass through."""
    if not path:
        return ""
    if path.startswith("http://") or path.startswith("https://"):
        return path
    if not path.startswith("/"):
        path = "/" + path
    return site_url() + path


def _resolve_template(template: str, **params: Any) -> str:
    """Шаблон с подстановками {ключ} → значения из params; None — пустая строка."""
    out = template
    for key, value in params.items():
        out = out.replace("{" + key + "}", str(value) if value is not None else "")
    return out


def path_for(key: str, **params: Any) -> str:
    """Absolute URL for one of the named paths (home / login / register / profile / …)."""
    template = get_config()["paths"].get(key, "/")
    return absolute(_resolve_template(template, **params))


def register_url() -> str:
    """Ссылка на регистрацию в Anime Social."""
    return path_for("register")


def login_url() -> str:
    """Ссылка на вход в Anime Social."""
    return path_for("login")


def recover_url() -> str:
    """Ссылка на восстановление пароля в Anime Social."""
    return path_for("recover")


def profile_url(user_id: int | str) -> str:
    """Ссылка на профиль человека в Anime Social."""
    return path_for("profile", user_id=user_id)


def avatar_url(user_id: int | str | None, photo: str | None, size: str = "medium") -> str:
    """Returns an absolute URL for a user's avatar of the requested size
    ('small' → 50px, 'medium' → 100px, 'full' → original). When either
    user_id or photo is missing, returns the no-avatar fallback."""
    cfg = get_config()
    if not user_id or not photo:
        return absolute(cfg["fallbacks"].get("avatar", "/img/noava.png"))
    key_map = {
        "small": "avatar_small",
        "medium": "avatar_medium",
        "full": "avatar_full",
        "large": "avatar_full",
    }
    template = cfg["uploads"].get(key_map.get(size, "avatar_medium"))
    if not template:
        return absolute(cfg["fallbacks"].get("avatar", "/img/noava.png"))
    return absolute(_resolve_template(template, user_id=user_id, photo=photo))


def cover_url(user_id: int | str | None, cover: str | None) -> str:
    """Полный адрес обложки профиля; нет id или файла — пусто."""
    if not user_id or not cover:
        return ""
    template = get_config()["uploads"].get("cover")
    if not template:
        return ""
    return absolute(_resolve_template(template, user_id=user_id, cover=cover))


def fon_url(user_id: int | str | None, fon: str | None) -> str:
    """Полный адрес фона профиля; нет id или файла — пусто."""
    if not user_id or not fon:
        return ""
    template = get_config()["uploads"].get("fon")
    if not template:
        return ""
    return absolute(_resolve_template(template, user_id=user_id, fon=fon))


def public_view() -> dict[str, Any]:
    """Safe-to-expose flat dict for /auth/config + frontend bootstrap.
    Contains ready-to-use absolute URLs — the frontend never has to know
    about templates or placeholders."""
    cfg = get_config()
    return {
        "site_name": cfg.get("site_name", "AnimeSocial"),
        "site_url": site_url(),
        "register_url": register_url(),
        "login_url": login_url(),
        "recover_url": recover_url(),
        "profile_url_template": absolute(cfg["paths"].get("profile", "/profile{user_id}")),
        "avatar_url_templates": {
            "small":  absolute(cfg["uploads"].get("avatar_small", "")),
            "medium": absolute(cfg["uploads"].get("avatar_medium", "")),
            "full":   absolute(cfg["uploads"].get("avatar_full", "")),
        },
        "cover_url_template": absolute(cfg["uploads"].get("cover", "")),
        "fon_url_template":   absolute(cfg["uploads"].get("fon", "")),
        "fallbacks": {
            "avatar": absolute(cfg["fallbacks"].get("avatar", "/img/noava.png")),
        },
    }
