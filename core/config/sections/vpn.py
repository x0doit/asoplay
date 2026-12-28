"""
VPN-мост (xray) из окружения: включён ли, ссылка VLESS, кому мост, запасной Shadowsocks, свой конфиг xray, как
часто сторож проверяет порт. Пути xray (шаблон, рабочий конфиг, журнал) — в config.py. Имена берут через config
(config.vpn_url()).

Автор: Чепела Даниэль Максимович.
"""
from __future__ import annotations

import os


def vpn_enabled() -> bool:
    """AV_VPN_ENABLED=0 выключает мост; по умолчанию он включён."""
    return os.environ.get("AV_VPN_ENABLED", "1").strip().lower() not in {"0", "false", "no", "off"}


def vpn_url() -> str:
    """AV_VPN_URL — ссылка VLESS (Reality) для моста."""
    return os.environ.get("AV_VPN_URL", "").strip()


def vpn_scope() -> str:
    """AV_VPN_SCOPE — кому мост: all — запасной путь для всех запросов наверх и источников видео (по умолчанию),
    images — только картинкам хостов, которым панель велела идти через мост (via vpn); остальное ходит напрямую."""
    scope = os.environ.get("AV_VPN_SCOPE", "all").strip().lower()
    return scope if scope in {"all", "images"} else "all"


def ss_address() -> str:
    """SS_ADDRESS — сервер запасного Shadowsocks."""
    return os.environ.get("SS_ADDRESS", "").strip()


def ss_password() -> str:
    """SS_PASSWORD — пароль запасного Shadowsocks."""
    return os.environ.get("SS_PASSWORD", "").strip()


def ss_port() -> str | None:
    """SS_PORT — порт запасного Shadowsocks, строкой: число из неё делает мост."""
    return os.environ.get("SS_PORT")


def ss_method() -> str:
    """SS_METHOD — шифр запасного Shadowsocks."""
    return os.environ.get("SS_METHOD", "chacha20-ietf-poly1305")


def vpn_config_file() -> str:
    """AV_VPN_CONFIG — путь к полному конфигу xray вместо шаблона."""
    return os.environ.get("AV_VPN_CONFIG", "").strip()


def vpn_watchdog_interval() -> float:
    """AV_VPN_WATCHDOG_INTERVAL — как часто сторож проверяет порт моста, секунды (не меньше 0,25)."""
    return max(0.25, float(os.environ.get("AV_VPN_WATCHDOG_INTERVAL", "0.5")))
