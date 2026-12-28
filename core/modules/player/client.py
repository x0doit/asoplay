"""
Прокси плеера, часть: клиент httpx.

Автор: Чепела Даниэль Максимович.

Один клиент на процесс: _client переприсваивают только startup и shutdown здесь, а читают его через _get_client —
копией его не брать. _send идёт по переходам вручную, сверяя каждый шаг со списком хостов, и повторяет шаг, если
соединение не установилось (запрос не ушёл): до _CONNECT_ATTEMPTS попыток, каждая — имя, TCP и TLS не дольше
_CONNECT_TIMEOUT; _send_hop — такой же шаг без переходов. _RefusalLog пишет отказы и сбои хостов в журнал без потопа.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

import httpx

from core.classes import http_public, tcp_info
from core.functions.player_hosts import proxy_url_refusal, syn_mss

log = logging.getLogger("asoplay.player_proxy")

_client: httpx.AsyncClient | None = None

# Переходы _send проходит вручную, проверяя каждый; их не больше, чем httpx проходит по умолчанию.
_MAX_REDIRECTS = 20
# Не соединилось (обрывы к хостам Kodik и CDN превью идут пачками, рукопожатие TLS изредка виснет) — новая попытка
# после короткой паузы. Попытка (имя, TCP и TLS вместе) — не дольше _CONNECT_TIMEOUT: http_public с tls_in_connect.
_CONNECT_TIMEOUT = 2.0
_CONNECT_ATTEMPTS = 4
_CONNECT_RETRY_PAUSE = 0.2
_STAGES = ("name", "tcp", "tls")  # этап в начале текста ошибки слоя


async def startup() -> None:
    """Клиент httpx плеера, если его нет или он закрыт: переходы — вручную в _send, соединения — только к публичным
    адресам, без прокси окружения."""
    global _client
    if _client is None or _client.is_closed:
        _client = httpx.AsyncClient(
            # Соединение — не дольше _CONNECT_TIMEOUT на попытку, попытки добавляет _send_once; чтение и прочее — 30 с
            timeout=httpx.Timeout(30.0, connect=_CONNECT_TIMEOUT),
            # Переходы — через _send: он сверяет каждый шаг со списком хостов.
            follow_redirects=False,
            # Соединяется только с публичными адресами имени, проверка — после разрешения (core/classes/http_public);
            # TLS — в том же сроке соединения, что имя и TCP; к Kodik, iv.okcdn.ru, vk.com и api.vk.ru — MSS 1400 в SYN.
            transport=http_public.transport(
                limits=httpx.Limits(max_connections=80, max_keepalive_connections=30), trust_env=False,
                tls_in_connect=True, mss_for=syn_mss),
            # Видеохостам важна задержка, и часть из них отказывает или падает через общий HTTP_PROXY xray.
            # Трафик плеера — напрямую; обычный слой прокси API по-прежнему ходит через vpn_bridge.
            trust_env=False,
            headers={
                "User-Agent": (
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/124.0 Safari/537.36"
                ),
                "Accept-Language": "ru,en;q=0.9",
            },
        )


async def shutdown() -> None:
    """Закрыть клиент плеера (остановка приложения)."""
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None


async def _get_client() -> httpx.AsyncClient:
    """Клиент плеера; нет его или он закрыт — сначала startup."""
    if _client is None or _client.is_closed:
        await startup()
    assert _client is not None
    return _client


class _RefusalLog:
    """Строки журнала об отказах (или сбоях) хостам: не больше одной в минуту на хост и LINES в минуту на все хосты,
    чтобы запросы к случайным хостам не залили журнал. Пропущенные события засчитываются в следующую строку. what —
    глагол строки: по умолчанию «refused», для сбоев источника — «upstream failed for»."""

    WINDOW = 60.0
    LINES = 30

    def __init__(self, what: str = "refused") -> None:
        """what — глагол строки журнала."""
        self._what = what
        self._hosts: dict[str, list] = {}  # хост -> [когда записана его строка, отказов с тех пор]
        self._minute: float | None = None
        self._lines = 0
        self._dropped = 0  # отказы сверх LINES и отказы хостов, что молчали две минуты

    def __call__(self, host: str, reason: str) -> None:
        """Отказ хосту host по причине reason: строка в журнал или прибавка к счёту пропущенных."""
        now = time.monotonic()
        if self._minute is None or now - self._minute >= self.WINDOW:
            self._minute, self._lines = now, 0
            # Хост хранит свой счёт ещё минуту — для своей следующей строки; потом счёт уходит в общий.
            for key, (at, quiet) in list(self._hosts.items()):
                if now - at >= 2 * self.WINDOW:
                    self._dropped += quiet
                    del self._hosts[key]
        entry = self._hosts.get(host)
        if entry is not None and now - entry[0] < self.WINDOW:
            entry[1] += 1
            return
        if self._lines >= self.LINES:
            self._dropped += 1
            return
        self._lines += 1
        quiet = entry[1] if entry is not None else 0
        dropped, self._dropped = self._dropped, 0
        log.info("player proxy %s %s (%s)%s%s", self._what, host, reason,
                 f"; {quiet} more for this host since its last line" if quiet else "",
                 f"; {dropped} more for other hosts not logged" if dropped else "")
        self._hosts[host] = [now, 0]


_log_refusal = _RefusalLog()
_log_direct_fallback = _RefusalLog("direct fallback")  # кадр с CDN ушёл на прокси (kodik_own.py): хост, без адреса
_log_upstream_failure = _RefusalLog("upstream failed for")  # текст ошибки источника — сюда, не в ответ
_log_connect_retry = _RefusalLog("connect retry for")  # повтор соединения: хост и попытка, без адреса с запросом
_log_connect_retry_failed = _RefusalLog("connect retry failed for")  # повтор тоже не соединился
_log_stream_break = _RefusalLog("upstream broke mid-body for")  # исключение апстрима посреди тела: хост, байт, тип
tcp_info.sink = _RefusalLog("tls stall at")  # TCP_INFO зависшего рукопожатия TLS (core/classes/tcp_info.py)


def _capped(timeout: Any) -> httpx.Timeout:
    """Срок запроса с соединением не дольше _CONNECT_TIMEOUT на попытку; чтение, запись и пул — как пришли."""
    t = httpx.Timeout(timeout)
    return httpx.Timeout(connect=min(t.connect or _CONNECT_TIMEOUT, _CONNECT_TIMEOUT), read=t.read, write=t.write,
                         pool=t.pool)


def _stage(exc: Exception) -> str:
    """Этап, на котором не соединилось: начало текста ошибки слоя (name, tcp, tls), иначе «?»."""
    head = str(exc).split(":", 1)[0]
    return head if head in _STAGES else "?"


async def _send_once(client: httpx.AsyncClient, request: httpx.Request, stream: bool, host: str) -> httpx.Response:
    """Шаг перехода: не соединилось (ConnectTimeout, ConnectError — запрос не ушёл) — новая попытка после короткой
    паузы, всего _CONNECT_ATTEMPTS. Отказ списка (Refused), ReadTimeout, PoolTimeout и обрыв посреди тела не
    повторяются. В журнал — хост, этап и попытка: в адресе бывают ключи, людей в журнале нет."""
    attempt = 1
    while True:
        try:
            return await client.send(request, stream=stream, follow_redirects=False)
        except http_public.Refused:
            raise
        except (httpx.ConnectTimeout, httpx.ConnectError) as exc:
            failed = f"{type(exc).__name__} at {_stage(exc)}"
            if attempt >= _CONNECT_ATTEMPTS:
                _log_connect_retry_failed(host, failed)
                raise
            attempt += 1
            _log_connect_retry(host, f"{failed}, attempt {attempt}")
        await asyncio.sleep(_CONNECT_RETRY_PAUSE)


async def _send_hop(method: str, url: str, *, stream: bool = False, **kwargs: Any) -> httpx.Response:
    """Один запрос без переходов и без списка хостов — адрес сверяет вызывающий (проба CDN Kodik): срок и попытки
    соединения — как у шага _send. Ответ закрывает вызывающий."""
    client = await _get_client()
    kwargs["timeout"] = _capped(kwargs.get("timeout", client.timeout))
    request = client.build_request(method, url, **kwargs)
    return await _send_once(client, request, stream, request.url.host)


async def _send(method: str, url: str, *, stream: bool = False, **kwargs: Any) -> httpx.Response:
    """Запрос клиентом плеера с переходами вручную: каждый шаг проходит proxy_url_refusal, а сам клиент соединяется
    только с публичными адресами. Срок соединения — _capped, какой бы timeout ни пришёл. Отказанный шаг —
    http_public.Refused; ответы, оставшиеся по пути, закрываются."""
    client = await _get_client()
    kwargs["timeout"] = _capped(kwargs.get("timeout", client.timeout))
    request = client.build_request(method, url, **kwargs)
    for _ in range(_MAX_REDIRECTS + 1):
        host = request.url.host
        refusal = proxy_url_refusal(str(request.url))
        if refusal:
            _log_refusal(host, refusal)
            raise http_public.Refused(f"{refusal}: {host}", request=request)
        try:
            response = await _send_once(client, request, stream, host)
        except http_public.Refused as exc:
            _log_refusal(host, str(exc))
            raise
        except httpx.InvalidURL as exc:
            # Следующий шаг httpx строит сам, даже если не идёт по нему; Location, который он не разобрал
            # (javascript:, data:), кончает цепочку как сбой источника, а не 500.
            raise httpx.RemoteProtocolError(f"bad redirect: {exc}", request=request) from exc
        if response.next_request is None:
            return response
        await response.aclose()
        request = response.next_request
    raise httpx.TooManyRedirects("Exceeded maximum allowed redirects.", request=request)
