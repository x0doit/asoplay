"""
Связь с Anime Social из окружения: сайт и адрес API, ключи клиента, сертификат, вход через соцсеть, адрес
возврата, ещё адреса её сайта, ключ шифрования токенов, общий секрет админ-API. Не путать с
core/config/animesocial.py: там адреса и картинки соцсети из animesocial.json, здесь — окружение связи
(API, ключи, токены). Имена берут через config (config.as_api_url()).

Автор: Чепела Даниэль Максимович.
"""
from __future__ import annotations

import os


def animesocial_site_url() -> str | None:
    """AV_ANIMESOCIAL_SITE_URL — сайт соцсети поверх animesocial.json."""
    return os.environ.get("AV_ANIMESOCIAL_SITE_URL")


def as_api_url() -> str:
    """AV_AS_API_URL — адрес API v2, если он не «сайт соцсети + /api/v2»."""
    return os.environ.get("AV_AS_API_URL", "").strip().rstrip("/")


def as_client_keys() -> tuple[str, str]:
    """Ключи клиента AsoPlay в соцсети: AV_AS_CLIENT_ID и AV_AS_CLIENT_SECRET."""
    return (os.environ.get("AV_AS_CLIENT_ID", "").strip(), os.environ.get("AV_AS_CLIENT_SECRET", "").strip())


def as_ca() -> str:
    """AV_AS_CA — сертификат соцсети (путь к файлу или «system»); пусто — certifi."""
    return os.environ.get("AV_AS_CA", "").strip()


def as_login_flag() -> bool:
    """AV_AS_LOGIN — включён ли вход через Anime Social."""
    return os.environ.get("AV_AS_LOGIN", "0").strip().lower() in ("1", "true", "yes", "on")


def as_redirect_uri() -> str:
    """AV_AS_REDIRECT_URI — адрес возврата после входа, если его нельзя вывести из запроса."""
    return os.environ.get("AV_AS_REDIRECT_URI", "").strip()


def as_origins() -> list[str]:
    """AV_AS_ORIGINS — ещё адреса сайта соцсети через запятую (кроме того, что в animesocial.json)."""
    return [o for o in os.environ.get("AV_AS_ORIGINS", "").split(",") if o.strip()]


def token_key() -> str:
    """AV_TOKEN_KEY — ключ шифрования токенов соцсети в базе (base64, 32 байта)."""
    return os.environ.get("AV_TOKEN_KEY", "").strip()


def admin_secret() -> bytes:
    """AV_ADMIN_SECRET — общий секрет с панелью Anime Social для подписи админ-API."""
    return os.environ.get("AV_ADMIN_SECRET", "").strip().encode("utf-8")
