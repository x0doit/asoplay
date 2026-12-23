"""
MSS в SYN прокси плеера к хостам Kodik (core/classes/tcp_mss.py): слой (core/classes/http_public.py) ведёт хосты Kodik
своим сокетом с TCP_MAXSEG до connect, прочие — прежним слоем; настоящее подключение даёт поток httpcore, который
передаёт байты и отдаёт сырой сокет (на нём держатся строки «tls stall at» и строка MSS).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import socket
import unittest
from unittest.mock import AsyncMock, patch

import anyio.abc

from core.classes import http_public, tcp_mss
from core.functions import player_hosts
from core.tests.player_guard.stubs import Recorder, addresses


class FakeSocket:
    """Сокет без сети: свои вызовы пишет в общий порядок."""

    def __init__(self, order):
        """order — общий список действий."""
        self.order = order

    def setsockopt(self, level, name, value):
        """Опция — в порядок."""
        self.order.append(("setsockopt", name, value))

    def setblocking(self, flag):
        """Режим — в порядок."""
        self.order.append(("setblocking", flag))

    def getsockopt(self, *args):
        """TCP_INFO у подставки нет."""
        raise OSError("no tcp_info here")

    def close(self):
        """Закрытие — в порядок."""
        self.order.append(("close",))


class FakeSockets:
    """Модуль socket для tcp_mss: настоящие константы, сокеты — подставки FakeSocket."""

    def __init__(self):
        """Порядок действий пуст."""
        self.order = []

    def __getattr__(self, name):
        """Константы — настоящие."""
        return getattr(socket, name)

    def socket(self, family, kind):
        """Новый сокет — в порядок."""
        self.order.append(("socket", family))
        return FakeSocket(self.order)


class TcpMss(unittest.IsolatedAsyncioTestCase):
    async def test_kodik_hosts_get_maxseg_before_connect_and_other_hosts_keep_the_old_layer(self):
        inner, sockets = Recorder([b""]), FakeSockets()
        layer = http_public.PublicOnlyBackend(inner, mss_for=player_hosts.syn_mss)
        loop = asyncio.get_running_loop()

        async def sock_connect(sock, address):
            sockets.order.append(("connect", address))

        with patch.object(http_public.anyio, "getaddrinfo", AsyncMock(return_value=addresses("93.184.216.34"))), \
                patch.object(tcp_mss, "socket", sockets), patch.object(tcp_mss, "_reported", True), \
                patch.object(loop, "sock_connect", sock_connect), \
                patch.object(anyio.abc.SocketStream, "from_socket", AsyncMock(return_value="stream")):
            await layer.connect_tcp("kodikplayer.com", 443)
            self.assertEqual(sockets.order, [
                ("socket", socket.AF_INET), ("setsockopt", socket.TCP_NODELAY, 1),
                ("setsockopt", socket.TCP_MAXSEG, player_hosts.KODIK_SYN_MSS), ("setblocking", False),
                ("connect", ("93.184.216.34", 443))])
            self.assertEqual(inner.hosts, [])
            await layer.connect_tcp("example.com", 443)
        self.assertEqual(inner.hosts, ["93.184.216.34"])
        self.assertEqual(len(sockets.order), 5)
        self.assertEqual(player_hosts.KODIK_SYN_MSS, 1400)

    async def test_a_real_connection_passes_bytes_and_gives_the_raw_socket(self):
        async def echo(reader, writer):
            writer.write(await reader.readexactly(4))
            await writer.drain()
            writer.close()

        server = await asyncio.start_server(echo, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        try:
            stream = await tcp_mss.connect("127.0.0.1", port, 1400, "localhost")
            await stream.write(b"ping")
            self.assertEqual(await stream.read(4, timeout=5), b"ping")
            # Сокет транспорта (у asyncio — TransportSocket), как и у прежнего слоя: getsockopt и адрес — его
            raw = stream.get_extra_info("socket")
            self.assertEqual(raw.getpeername()[1], port)
            self.assertEqual(raw.getsockopt(socket.SOL_SOCKET, socket.SO_TYPE), socket.SOCK_STREAM)
            await stream.aclose()
        finally:
            server.close()
            await server.wait_closed()


if __name__ == "__main__":
    unittest.main()
