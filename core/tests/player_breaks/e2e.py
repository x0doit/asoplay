"""
Обрыв источника посреди видео под настоящим uvicorn: приложение — настоящее (core.core.app в обёртке ухода
core/classes/drain.py), фильтр журнала и настройки uvicorn — тем же путём, что на проде: prepare() из core/worker.py.
Источник — поддельный CDN на 127.0.0.1: заголовки с Content-Length, часть тела, потом закрытие (RemoteProtocolError)
или тишина (ReadTimeout). Подменены только шаги до источника: player_client._send идёт к поддельному CDN через
транспорт, что оставляет у ответа исходный адрес (хост в строке — внешний, как на проде); выключенные плееры и
реклама — «можно». Поток тела, StreamingResponse, слои приложения и uvicorn — настоящие.

Без фильтра uvicorn пишет ERROR «Exception in ASGI application» на каждый обрыв потока (вид А), и исключение в нём —
голый UpstreamBodyBroke, не группа. С фильтром ERROR нет, а каждый снятый учтён: строкой INFO «upstream broke mid-body
for» или прибавкой «N more» в следующей строке хоста. Обрыв плейлиста, который читается целиком (вид Б), — 502 и та
же строка, без ERROR и без фильтра.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/player_breaks: вход (core/tests/test_player_breaks.py) собирает части по порядку.
"""
import asyncio
import io
import logging
import re
import socket
import unittest
from unittest.mock import patch

import httpx
import uvicorn

from core import worker
from core.classes.adblock import engine as adblock
from core.functions import site_settings
from core.modules.player import breaks, client as player_client, fetch as player_fetch
from core.modules.player.breaks import UpstreamBodyBroke

PART = 300  # байт тела до обрыва
P14, KODIK, OK = "p14.solodcdn.com", "cloud.kodik-storage.com", "vd715.okcdn.ru"
# (случай, адрес у источника, вид): хост P14 обрывается трижды, третий раз — после окна его строки
CASES = (("А1", f"https://{P14}/close1.mp4", "А"),
         ("А2", f"https://{P14}/stall2.mp4", "А"),  # тот же хост в окне строки: строки нет, обрыв — в счёт
         ("Б1", f"https://{KODIK}/index.m3u8", "Б"),
         ("А3", f"https://{OK}/close3.mp4", "А"),
         ("А4", f"https://{P14}/close4.mp4", "А"))
LINE = "INFO:asoplay.player_proxy:player proxy upstream broke mid-body for {} (RemoteProtocolError after 300 bytes)"


async def cdn(reader, writer):
    """Поддельный CDN: заголовки с длиной 1000 и PART байт тела; /stall… — тишина, пока прокси не закроет соединение
    после тайм-аута чтения, иначе — закрытие посреди тела."""
    path = (await reader.readuntil(b"\r\n\r\n")).split(b" ", 2)[1]
    kind = b"application/vnd.apple.mpegurl" if path.endswith(b".m3u8") else b"video/mp4"
    writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: " + kind + b"\r\nContent-Length: 1000\r\n\r\n" + b"v" * PART)
    await writer.drain()
    if path.startswith(b"/stall"):
        await reader.read()
    writer.close()


class ToCdn(httpx.AsyncBaseTransport):
    """Запрос уходит на поддельный CDN; у ответа клиент сам ставит исходный запрос (хост в строке — внешний)."""

    def __init__(self, port):
        self.port, self.inner = port, httpx.AsyncHTTPTransport()

    async def handle_async_request(self, request):
        url = request.url.copy_with(scheme="http", host="127.0.0.1", port=self.port)
        return await self.inner.handle_async_request(httpx.Request(
            request.method, url, headers=request.headers, stream=request.stream, extensions=request.extensions))

    async def aclose(self):
        await self.inner.aclose()


class Errors(logging.Handler):
    """Записи «uvicorn.error» от ERROR, что прошли фильтры логгера, — то, что ушло бы в журнал."""

    def __init__(self):
        super().__init__(logging.ERROR)
        self.records = []

    def emit(self, record):
        self.records.append(record)


class UnderUvicorn(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.cdn = await asyncio.start_server(cdn, "127.0.0.1", 0)
        self.upstream = httpx.AsyncClient(transport=ToCdn(self.cdn.sockets[0].getsockname()[1]),
                                          timeout=httpx.Timeout(5.0, read=2.0))  # закрытие всегда раньше тайм-аута

        async def send(method, url, *, stream=False, **kwargs):
            """player_client._send без списка хостов и переходов: один запрос к поддельному CDN."""
            return await self.upstream.send(self.upstream.build_request(method, url, **kwargs), stream=stream)

        for target, name, value in ((player_client, "_send", send),
                                    (player_fetch, "is_disabled_player_url", lambda url: False),
                                    (site_settings, "player_off", lambda url: False),
                                    (adblock, "should_block", lambda url: (False, ""))):
            self.enterContext(patch.object(target, name, value))
        # Свежий предел строк с окном 30 с: А1–А3 укладываются в него на любой машине; перед А4 строка хоста P14
        # «стареет» на окно (run_cases), и третий обрыв P14 — уже со строкой и «1 more», без ожидания
        self.limit = player_client._RefusalLog("upstream broke mid-body for")
        self.limit.WINDOW = 30.0
        self.enterContext(patch.object(player_client, "_log_stream_break", self.limit))

    async def asyncTearDown(self):
        await self.upstream.aclose()
        self.cdn.close()
        await self.cdn.wait_closed()

    async def run_cases(self, filtered):
        """CASES через прокси под uvicorn: что видел зритель по случаям, строки INFO прокси, записи ERROR uvicorn,
        его журнал текстом."""
        with patch.object(worker.uvicorn, "Config") as started:
            worker.prepare(deferred=False)  # фильтр, обёртка и настройки — тем же путём, что на проде
        logger = logging.getLogger("uvicorn.error")
        if not filtered:
            self.enterContext(patch.object(logger, "filters", [f for f in logger.filters
                                                               if not isinstance(f, breaks.BodyBreakFilter)]))
        journal = io.StringIO()
        with patch("sys.stderr", journal), patch("sys.stdout", io.StringIO()):
            config = uvicorn.Config(*started.call_args.args, **{**started.call_args.kwargs, "lifespan": "off"})
        errors = Errors()
        logger.addHandler(errors)
        self.addCleanup(logger.removeHandler, errors)
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(config)
        serving = asyncio.create_task(server.serve(sockets=[sock]))
        while not server.started:
            if serving.done():
                serving.result()  # не поднялся — его исключение здесь
            await asyncio.sleep(0.02)
        seen, proxy = {}, f"http://127.0.0.1:{sock.getsockname()[1]}/player/proxy"
        with self.assertLogs(player_client.log, "INFO") as lines:
            async with httpx.AsyncClient(timeout=10) as browser:
                for case, url, _ in CASES:
                    if case == "А4":  # строка хоста P14 «стареет» на окно: А4 — после окна; часы не подменяются
                        self.limit._hosts[P14][0] -= self.limit.WINDOW
                    status, got, end = None, 0, "complete"
                    try:
                        async with browser.stream("GET", proxy, params={"url": url}) as resp:
                            status = resp.status_code
                            async for chunk in resp.aiter_bytes():
                                got += len(chunk)
                    except httpx.HTTPError as exc:
                        end = type(exc).__name__
                    seen[case] = (status, got, end)
        server.should_exit = True
        await serving
        self.check_viewer(seen)
        self.assertEqual(lines.output, [LINE.format(P14), LINE.format(KODIK), LINE.format(OK),
                                        LINE.format(P14) + "; 1 more for this host since its last line"])
        return lines.output, errors.records, journal.getvalue()

    def check_viewer(self, seen):
        """Зритель: вид А — 200 и PART байт, потом обрыв соединения; вид Б — 502 целиком."""
        for case, _, kind in CASES:
            with self.subTest(case=case):
                status, got, end = seen[case]
                if kind == "А":
                    self.assertEqual((status, got), (200, PART))
                    self.assertNotEqual(end, "complete")
                else:
                    self.assertEqual((status, end), (502, "complete"))

    async def test_without_the_filter_every_stream_break_is_an_error_with_a_bare_break(self):
        _, errors, journal = await self.run_cases(filtered=False)
        self.assertEqual(journal.count("Exception in ASGI application"), 4)  # А1–А4; Б1 (502) — без ERROR
        self.assertEqual([type(r.exc_info[1]) for r in errors], [UpstreamBodyBroke] * 4)  # голым, не группой
        self.assertTrue(all(isinstance(r.exc_info[1].__cause__, httpx.HTTPError) for r in errors))

    async def test_with_the_filter_there_is_no_error_and_every_dropped_one_is_counted(self):
        lines, errors, journal = await self.run_cases(filtered=True)
        self.assertEqual(errors, [])
        self.assertNotIn("Exception in ASGI application", journal)
        self.assertNotIn("Traceback", journal)
        # Снято четыре ERROR (столько пишет uvicorn без фильтра): строки потока и их «N more» дают те же четыре
        stream = [line for line in lines if KODIK not in line]
        more = sum(int(n) for line in stream for n in re.findall(r"; (\d+) more for this host", line))
        self.assertEqual(len(stream) + more, 4)


if __name__ == "__main__":
    unittest.main()
