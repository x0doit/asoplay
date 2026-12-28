"""
MSS в SYN прокси плеера к хостам Kodik, к iv.okcdn.ru, vk.com и api.vk.ru (core/classes/tcp_mss.py): слой
(core/classes/http_public.py) ведёт их своим сокетом с TCP_MAXSEG до connect, прочие (видео okcdn.ru, поддомены и
соседи VK) — прежним слоем, строка MSS — одна на процесс на домен; настоящее подключение даёт поток httpcore,
который передаёт байты и отдаёт сырой сокет (на нём держатся строки «tls stall at» и строка MSS).

Автор: Чепела Даниэль Максимович.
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
    async def test_kodik_iv_okcdn_and_vk_get_maxseg_before_connect_others_keep_the_old_layer_one_line_per_domain(self):
        inner, sockets = Recorder([b""]), FakeSockets()
        layer = http_public.PublicOnlyBackend(inner, mss_for=player_hosts.syn_mss)
        loop = asyncio.get_running_loop()

        async def sock_connect(sock, address):
            sockets.order.append(("connect", address))

        with patch.object(http_public.anyio, "getaddrinfo", AsyncMock(return_value=addresses("93.184.216.34"))), \
                patch.object(tcp_mss, "socket", sockets), patch.object(tcp_mss, "_reported", set()), \
                patch.object(loop, "sock_connect", sock_connect), \
                patch.object(anyio.abc.SocketStream, "from_socket", AsyncMock(return_value="stream")), \
                self.assertLogs("asoplay.player_proxy", "INFO") as logs:
            await layer.connect_tcp("kodikplayer.com", 443)
            self.assertEqual(sockets.order, [
                ("socket", socket.AF_INET), ("setsockopt", socket.TCP_NODELAY, 1),
                ("setsockopt", socket.TCP_MAXSEG, player_hosts.SYN_MSS), ("setblocking", False),
                ("connect", ("93.184.216.34", 443))])
            self.assertEqual(inner.hosts, [])
            await layer.connect_tcp("iv.okcdn.ru", 443)
            for host in ("p2.kodikplayer.com", "vk.com", "api.vk.ru"):
                await layer.connect_tcp(host, 443)
            self.assertEqual(sockets.order[5:], sockets.order[:5] * 4)
            for host in ("example.com", "vd1.okcdn.ru", "vkuser.net", "m.vk.com", "vk.ru", "vkvideo.ru"):
                await layer.connect_tcp(host, 443)
        self.assertEqual(inner.hosts, ["93.184.216.34"] * 6)
        self.assertEqual(len(sockets.order), 25)
        # Строка MSS — одна на домен: у p2.kodikplayer.com её нет, она уже была у kodikplayer.com
        self.assertEqual([line.split(": asked")[0] for line in logs.output], [
            "INFO:asoplay.player_proxy:player proxy tcp mss for kodikplayer.com",
            "INFO:asoplay.player_proxy:player proxy tcp mss for iv.okcdn.ru",
            "INFO:asoplay.player_proxy:player proxy tcp mss for vk.com",
            "INFO:asoplay.player_proxy:player proxy tcp mss for api.vk.ru"])
        self.assertEqual(player_hosts.SYN_MSS, 1400)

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
