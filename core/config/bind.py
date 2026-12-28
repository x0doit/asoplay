"""
Адрес и порт сервера — одно правило для приложения и для родителя (core/classes/supervisor.py).

Автор: Чепела Даниэль Максимович.

Окружение (AV_BIND_HOST, AV_BIND_PORT), затем .env, затем 127.0.0.1:8787. Приложение читает .env в окружение при
старте (env.load), и для него правило то же, что было в config.bind_host и bind_port. Родитель приложение не
импортирует и окружение не трогает: из .env он берёт только эти два имени. Модуль — без импортов приложения.
"""
from __future__ import annotations

import os

from core.config.env import ENV_FILE

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8787


def _from_env_file(name: str) -> str | None:
    """Значение из .env, если в окружении его нет; python-dotenv не обязателен, как в env.load."""
    try:
        from dotenv import dotenv_values
    except ImportError:
        return None
    return dotenv_values(ENV_FILE).get(name) if ENV_FILE.is_file() else None


def _value(name: str, default: str) -> str:
    """Окружение, затем .env, затем default; пустое значение — тоже значение, как было у os.environ.get."""
    value = os.environ.get(name)
    if value is None:
        value = _from_env_file(name)
    return default if value is None else value


def host() -> str:
    """Адрес, на котором слушает сервер."""
    return _value("AV_BIND_HOST", DEFAULT_HOST)


def port() -> int:
    """Порт сервера."""
    return int(_value("AV_BIND_PORT", str(DEFAULT_PORT)))
