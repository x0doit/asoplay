"""
VPN-мост: запасной путь для запросов к хосту, недоступному напрямую, — жизненный цикл локального xray.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запросы идут напрямую; только хост, недоступный напрямую, повторяется через локальный HTTP-прокси моста (route_order в
core/classes/http.py, source_call в core/functions/source_routing.py). Конфиг и процесс xray — в
core/classes/vpn/xray.py; его функции и константы берутся через модуль (xray.launch и т. д.), чтобы у каждой была одна
точка подмены. При импорте ничего не запускается: activate() зовёт обработчик старта FastAPI.

destinations_pinned() — xray запущен этим процессом с рабочим конфигом, где назначение не подменяется именем из
TLS (routeOnly, core/classes/vpn/xray.py prepare_runtime). Чужой уже работающий xray (порт занят — «reusing») может
быть со старым конфигом: клиент картинок через мост (core/classes/http_bridge.py) тогда не ходит.

Порт моста пробуют только activate() и сторож (свой поток, раз в AV_VPN_WATCHDOG_INTERVAL секунд): is_active() и
proxy_url() читают флаг _port_up и на пути запроса не подключаются. Порт замолчал — сторож сразу снимает флаг и
поднимает мост заново.

Запрет (banned): при замене без простоя порт xray до выхода прежнего процесса — его. Новый до ступени «мост»
(core/lifecycle.py) мост не трогает: proxy_url() — None; картинка «via vpn» ждёт снятия (wait_window).
"""
from __future__ import annotations

import asyncio
import atexit
import logging
import os
import subprocess
import threading

from core.classes.vpn import xray
from core.config import config

log = logging.getLogger("asoplay.vpn")

VPN_PROXY_URL = xray.VPN_PROXY_URL  # для core.py (журнал старта) и proxy_url()
_BRIDGE_PROXY_VALUES = {xray.VPN_PROXY_URL, xray.VPN_SOCKS_URL}

_xray_proc: subprocess.Popen | None = None
_bridge_desired = False
_pinned = False  # xray запущен здесь с рабочим конфигом, где назначение не подменяется (routeOnly)
_port_up = False  # порт моста отвечал при последней проверке: activate() или сторожа
_restart_lock = threading.Lock()
_watchdog_stop = threading.Event()
_watchdog_thread: threading.Thread | None = None
banned = False  # замена без простоя: до ступени «мост» порт xray — у прежнего процесса (ставит core/lifecycle.py)
WINDOW_WAIT = 15.0  # сколько картинка «via vpn» ждёт снятия запрета
POLL = 0.2  # опрос флага запрета


def is_enabled() -> bool:
    """Мост включён настройкой (AV_VPN_ENABLED)."""
    return config.vpn_enabled()


def _restart_bridge_locked() -> bool:
    """Поднять мост заново, если порт не отвечает (под _restart_lock)."""
    if not is_enabled():
        return False
    if xray.port_alive(xray.VPN_HOST, xray.VPN_HTTP_PORT, timeout=0.25):
        return True
    log.warning("VPN bridge port %s is down; restarting bridge", VPN_PROXY_URL)
    return activate()


def activate() -> bool:
    """Spin up xray. Returns True when its HTTP proxy is up; callers send a
    request through it only after the direct path to that host failed."""
    global _xray_proc, _bridge_desired, _pinned, _port_up
    clear_env()
    if not is_enabled():
        _bridge_desired = _port_up = False
        log.info("VPN bridge disabled by AV_VPN_ENABLED; using direct outbound")
        return False
    if xray.port_alive(xray.VPN_HOST, xray.VPN_HTTP_PORT):
        _bridge_desired = _port_up = True
        _pinned = False  # чужой процесс: его конфиг неизвестен
        log.info("VPN already listening on %s (reusing; images will not go through it)", VPN_PROXY_URL)
        return True
    config_path = xray.prepare_runtime()
    if config_path is None:
        _bridge_desired = _port_up = False
        return False
    _bridge_desired = True
    _xray_proc = xray.launch(config_path)
    _pinned = _port_up = _xray_proc is not None  # launch отдаёт процесс, только когда порт поднялся
    if _xray_proc is None:
        return False
    atexit.register(shutdown)
    return True


def clear_env() -> None:
    """Remove proxy variables that point at this bridge.

    The bridge is a per-request fallback, never a process-wide proxy, so such
    variables can only come from an older version or a parent process. Custom
    user proxy variables are left untouched.
    """
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
        value = (os.environ.get(key) or "").rstrip("/")
        if value in _BRIDGE_PROXY_VALUES:
            os.environ.pop(key, None)


def ensure_active() -> bool:
    """Keep the local xray port up while the bridge is wanted: a dead port is
    restarted under the lock. Only the watchdog calls it (_watch_once)."""
    global _bridge_desired
    if not is_enabled():
        _bridge_desired = False
        return False
    if xray.port_alive(xray.VPN_HOST, xray.VPN_HTTP_PORT, timeout=0.25):
        return True
    if not _bridge_desired:
        return False
    with _restart_lock:
        return _restart_bridge_locked()


def _watch_once() -> None:
    """Шаг сторожа: мост нужен — проба порта. Порт молчит — флаг снимается сразу, до перезапуска: пока мост
    поднимается (до 8 с), маршрута через него нет."""
    global _port_up
    if not _bridge_desired:
        return
    if xray.port_alive(xray.VPN_HOST, xray.VPN_HTTP_PORT, timeout=0.2):
        _port_up = True
        return
    _port_up = False
    _port_up = ensure_active()


def start_watchdog() -> None:
    """Start a lightweight supervisor for the local xray bridge."""
    global _watchdog_thread
    if not is_enabled():
        return
    if _watchdog_thread and _watchdog_thread.is_alive():
        return
    _watchdog_stop.clear()
    interval = config.vpn_watchdog_interval()

    def _loop() -> None:
        """Раз в interval секунд — шаг сторожа. Он один поднимает мост и пишет флаг, поэтому сбой шага его не
        останавливает: первый сбой подряд — в журнал с разбором, повторы молчат до удачного шага, чтобы сбой на
        каждом шаге не писал разбор дважды в секунду."""
        failing = False
        while not _watchdog_stop.wait(interval):
            try:
                _watch_once()
                failing = False
            except Exception:  # noqa: BLE001
                if not failing:
                    log.exception("VPN bridge watchdog step failed")
                failing = True

    _watchdog_thread = threading.Thread(
        target=_loop,
        name="asoplay-vpn-watchdog",
        daemon=True,
    )
    _watchdog_thread.start()


def stop_watchdog() -> None:
    """Остановить сторожа и дождаться его потока (до 2 с)."""
    _watchdog_stop.set()
    if _watchdog_thread and _watchdog_thread.is_alive():
        _watchdog_thread.join(timeout=2)


def shutdown() -> None:
    """Остановить сторожа и xray, убрать переменные прокси моста."""
    global _xray_proc, _bridge_desired, _pinned, _port_up
    _bridge_desired = False
    _pinned = False
    stop_watchdog()
    _port_up = False
    if _xray_proc and _xray_proc.poll() is None:
        try:
            _xray_proc.terminate()
            _xray_proc.wait(timeout=3)
        except OSError:
            try:
                _xray_proc.kill()
            except OSError:
                pass
    _xray_proc = None
    clear_env()


def is_active() -> bool:
    """True while the bridge is wanted and its HTTP proxy port answered the last
    check (activate or the watchdog). No connection here: it runs on the request path."""
    return is_enabled() and _bridge_desired and _port_up


def destinations_pinned() -> bool:
    """Мост работает и запущен этим процессом с конфигом без подмены назначения (routeOnly)."""
    return _pinned and is_active()


async def wait_window() -> None:
    """Пока стоит запрет — ждать его снятия, не дольше WINDOW_WAIT; запрета нет — сразу. Опрос, а не Event: событие,
    созданное при импорте, привязалось бы к первому циклу событий."""
    for _ in range(round(WINDOW_WAIT / POLL)):
        if not banned:
            return
        await asyncio.sleep(POLL)


def proxy_url() -> str | None:
    """The bridge's HTTP proxy for a fallback request, or None when it is off
    or down. Nothing is probed here: the watchdog checks the port and restarts
    the bridge (_watch_once)."""
    if banned or not is_active():
        return None
    return VPN_PROXY_URL
