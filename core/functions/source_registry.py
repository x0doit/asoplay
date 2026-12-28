"""
Реестр источников видео: скрейперы anicli-api (SOURCES) и свои клиенты (NATIVE_SOURCES, core/classes/sources).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Загружает реестр startup() при запуске сервера (core.py, в потоке, до приёма соединений); импорт модуля ничего не
грузит. Словари заполняются на месте — на это опираются подмены в проверках. Снаружи имена реестра берут через
core/functions/sources.py, там же ключи найденного; вызов источника напрямую или через мост VPN —
core/functions/source_routing.py.
"""
from __future__ import annotations

import logging
import threading
from typing import Any

from fastapi import HTTPException

from core.classes.sources.oldyummy import OldYummy

log = logging.getLogger("asoplay")  # тот же журнал, что у sources.py и core.py


# ---------- source registry ----------
SOURCES: dict[str, Any] = {}
NATIVE_SOURCES: dict[str, Any] = {}


def _register(name: str, import_paths: list[str]) -> None:
    """Первый модуль из import_paths, где есть Extractor, — в реестр под именем name; ни одного — предупреждение."""
    for path in import_paths:
        try:
            module = __import__(path, fromlist=["Extractor"])
            cls = getattr(module, "Extractor", None)
            if cls is None:
                continue
            SOURCES[name] = cls()
            log.info("source loaded: %s (%s)", name, path)
            return
        except Exception as exc:
            log.debug("skip %s (%s): %s", name, path, exc)
    log.warning("source not available: %s", name)


# Что грузит startup(): скрейперы anicli-api по имени модуля и свои клиенты (id → класс). Те же id — в панели
# (site_settings.SOURCES) и в порядке плеера по умолчанию (design/EDDAS/js/player/settings.js): сверяет
# core/tests/test_source_parity.py
ANICLI = ("yummy_anime", "anilibria", "sameband")
NATIVE = {"oldyummy": OldYummy}
_load_lock = threading.Lock()
_loaded = False


def startup() -> None:
    """Загрузить реестр: скрейперы anicli-api (ANICLI) и свои клиенты (NATIVE). Зовёт core.py при запуске сервера
    (в потоке), до приёма соединений; повторный и одновременный вызов ничего не делает. SOURCES и NATIVE_SOURCES
    заполняются на месте — на это опираются подмены в проверках."""
    global _loaded
    with _load_lock:
        if _loaded:
            return
        for name in ANICLI:
            _register(name, [f"anicli_api.source.{name}"])
        for name, cls in NATIVE.items():
            try:
                NATIVE_SOURCES[name] = cls()
                log.info("source loaded: %s (native)", name)
            except Exception as exc:
                log.warning("native %s failed to load: %s", name, exc)
        if not SOURCES:
            log.error("ни один источник anicli-api не загрузился. pip install anicli-api")
        _loaded = True


def get_extractor(source: str):
    """Скрейпер anicli-api по имени; нет такого — 400 со списком доступных."""
    if source not in SOURCES:
        raise HTTPException(400, f"source '{source}' недоступен. Доступные: {list(SOURCES)}")
    return SOURCES[source]


def all_sources() -> list[str]:
    """Все загруженные источники: сначала anicli-api, затем свои."""
    return list(SOURCES) + list(NATIVE_SOURCES)
