"""
Соединение сервер–сервер с realtime Anime Social: адрес, подключение и вход, отправка из очереди, повторы и журнал
простоя — LinkConnection, миксин SocialLink (core/classes/as_realtime.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Адрес realtime — из /system/config соцсети (realtime.url), в своём потоке; помнится URL_TTL или до URL_STALE_AFTER
неудач подряд. Попытка до ready — не дольше ATTEMPT_TIMEOUT; обрыв — снова через FIRST_RETRY, 2, 4… до BACKOFF_MAX
секунд; ключи не приняты — через BAD_KEYS_WAIT. ready нет дольше DOWN_ERROR_AFTER — ERROR в журнал, не чаще раза
в минуту. Сертификат — как в HTTP-запросах (as_api): certifi или AV_AS_CA.
"""
from __future__ import annotations

import asyncio
import concurrent.futures
import functools
import json
import logging
import ssl
import time

import certifi
import websockets

from core.classes import as_api, as_sessions
from core.config import config

log = logging.getLogger("asoplay.as_realtime")

OPEN_TIMEOUT = 10
ATTEMPT_TIMEOUT = 20      # адрес, подключение и вход — до ready, не дольше
# 1, 2, 4… до 30 секунд, как просит соцсеть; ключи не приняты — раз в 5 минут
FIRST_RETRY = 1
BACKOFF_MAX = 30
BAD_KEYS_WAIT = 300
URL_TTL = 86_400          # адрес realtime перечитывается раз в сутки…
URL_STALE_AFTER = 3       # …или после стольких неудач подряд
DOWN_ERROR_AFTER = 60     # ready нет дольше — ERROR в журнал, не чаще раза в минуту


def _tls(url: str) -> ssl.SSLContext | None:
    """Сертификат соцсети — как в HTTP-запросах (as_api): certifi или AV_AS_CA."""
    if not url.startswith("wss://"):
        return None
    return _tls_context(config.as_ca())


@functools.lru_cache(maxsize=4)
def _tls_context(ca: str) -> ssl.SSLContext:
    """Контекст TLS для ca — один на процесс: чтение списка сертификатов держит цикл событий около 0,2 с, а
    переподключение не должно его держать на каждой попытке."""
    if ca.lower() == "system":
        return ssl.create_default_context()
    return ssl.create_default_context(cafile=ca or certifi.where())


class LinkConnection:
    """Соединение с realtime соцсети: адрес, попытка до ready, отправка из очереди, повторы, журнал простоя.

    Миксин SocialLink (core/classes/as_realtime.py): своего состояния нет. Берёт у SocialLink:
    - атрибуты из SocialLink.__init__: _connect, _deadline, _down_logged, _down_since, _queue, _snapshot, _url_at,
      _url_pool, connected, generation, ready, url;
    - методы SocialLink: _handle, _notify."""
    # ----- соединение -----
    async def _realtime_url(self, failures: int = 0) -> str:
        """Адрес realtime соцсети из её /system/config (realtime.url). Запомненный — пока не прошло URL_TTL и не было
        URL_STALE_AFTER неудач подряд. Нет адреса или не ws(s) — ASApiError bad_response."""
        if self.url and failures < URL_STALE_AFTER and time.monotonic() - self._url_at < URL_TTL:
            return self.url
        if self._url_pool is None:
            self._url_pool = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="as-realtime-url")
        loop = asyncio.get_running_loop()
        system = await loop.run_in_executor(self._url_pool, as_api.call, "GET", "/system/config")
        url = str(((system or {}).get("realtime") or {}).get("url") or "") if isinstance(system, dict) else ""
        if not url.startswith(("wss://", "ws://")):
            raise as_api.ASApiError(502, "bad_response", "no realtime.url in /system/config")
        self._url_at = time.monotonic()
        return url

    async def run_once(self, failures: int = 0) -> str:
        """Одно соединение от входа до обрыва. Возвращает, чем кончилось: closed | invalid_client. До ready —
        не дольше ATTEMPT_TIMEOUT (TimeoutError), после ready срока нет."""
        async with asyncio.timeout(ATTEMPT_TIMEOUT) as deadline:
            self._deadline = deadline
            self.url = await self._realtime_url(failures)
            client_id, secret = config.as_client_keys()
            async with self._connect(self.url, ssl=_tls(self.url), open_timeout=OPEN_TIMEOUT,
                                     max_size=8 * 1024 * 1024) as ws:
                await ws.send(json.dumps({"type": "auth", "client_id": client_id, "client_secret": secret}))
                # Кадры до подключения снимок заменит; кадры с этой минуты — в очередь и следом за снимком: изменение
                # за время его построения и отправки не теряется (кадр несёт всё о человеке, повтор безвреден)
                while not self._queue.empty():
                    self._queue.get_nowait()
                self.connected = True
                sender: asyncio.Task | None = None
                try:
                    # Снимок можно слать сразу за входом: соцсеть обработает его после ready
                    await ws.send(json.dumps({"type": "snapshot", **await self._snapshot()}, ensure_ascii=False))
                    sender = asyncio.create_task(self._send_loop(ws))
                    async for message in ws:
                        outcome = await self._handle(message)
                        if outcome:
                            return outcome
                finally:
                    self.connected = False
                    if sender is not None:
                        sender.cancel()
                    if self.ready:
                        self.ready = False
                        self._down_since = time.monotonic()
                        self._notify({"type": "closed", "generation": self.generation})
        return "closed"

    async def _send_loop(self, ws) -> None:
        """Кадры из очереди — соцсети, пока соединение живо."""
        while True:
            frame = await self._queue.get()
            await ws.send(json.dumps(frame, ensure_ascii=False))
            await asyncio.sleep(0)  # длинная очередь не держит цикл событий: get и send могут не ждать вовсе

    def _log_if_down(self) -> None:
        """ready нет дольше DOWN_ERROR_AFTER при включённом входе — ERROR в журнал, не чаще раза в минуту: залипшее
        соединение должно быть видно (события просмотра и «в сети» ждут его)."""
        now = time.monotonic()
        if self.ready or now - self._down_since < DOWN_ERROR_AFTER or now - self._down_logged < 60:
            return
        self._down_logged = now
        log.error("Anime Social realtime has been down for %d s: watch events and online status wait for it",
                  now - self._down_since)

    async def _loop(self) -> None:
        """Соединение с повторами: вход через соцсеть выключен — ждать; обрыв или попытка без ready за ATTEMPT_TIMEOUT —
        снова через FIRST_RETRY, 2, 4… до BACKOFF_MAX секунд, что бы ни случилось; ключи не приняты — через
        BAD_KEYS_WAIT."""
        failures = 0
        while True:
            if not as_sessions.enabled():
                self._down_since = time.monotonic()  # вход выключен — это не простой соединения
                await asyncio.sleep(BACKOFF_MAX)
                continue
            self._log_if_down()
            outcome = "closed"
            try:
                outcome = await self.run_once(failures)
                failures = 0
            except asyncio.CancelledError:
                raise
            except TimeoutError:
                failures += 1
                log.warning("Anime Social realtime: no ready within %s s; trying again", ATTEMPT_TIMEOUT)
            except websockets.ConnectionClosed as exc:
                # Неверные ключи или адрес: соцсеть закрывает с 4001 раньше, чем мы дочитали её кадр ошибки
                failures += 1
                if exc.rcvd is not None and exc.rcvd.code == 4001:
                    outcome = "invalid_client"
                    log.error("Anime Social realtime refused AsoPlay: %s", exc.rcvd.reason or "invalid_client")
                else:
                    log.warning("Anime Social realtime connection closed: %s", exc)
            except Exception as exc:  # noqa: BLE001 — сеть, сертификат, перезапуск соцсети: просто ещё раз
                failures += 1
                log.warning("Anime Social realtime connection failed: %s", exc)
            if outcome == "invalid_client":
                await asyncio.sleep(BAD_KEYS_WAIT)
            else:
                await asyncio.sleep(FIRST_RETRY if failures == 0 else min(BACKOFF_MAX, 2 ** (failures - 1)))
