"""
Подключение прокси плеера с MSS в нашем SYN: TCP_MAXSEG ставится до connect.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Прогон MSS 23.12 (180 рукопожатий с прода): с обычным MSS у хостов Kodik зависало 16 рукопожатий TLS из 60 — к нам
доходил только маленький хвост ответа, полноразмерные сегменты терялись; с MSS 1400 в SYN — ни одного. httpcore ставит
socket_options после соединения (AnyIOBackend.connect_tcp), а MSS в SYN задаёт только опция до connect. Поэтому сокет
для таких хостов создаётся здесь: TCP_NODELAY (как у anyio) и TCP_MAXSEG до connect, неблокирующий sock_connect, потом
anyio SocketStream.from_socket и поток httpcore. Адрес приходит уже проверенным (core/classes/http_public.py, _first):
имя здесь заново не разрешается. Первое такое подключение процесса к каждому домену (две последние метки имени:
kodikplayer.com, okcdn.ru) пишет в журнал хост и advmss из TCP_INFO — по этой строке на проде видно, что MSS применён;
TCP_MAXSEG не встал (Windows) — строка об этом, подключение идёт без него.
"""
from __future__ import annotations

import asyncio
import ipaddress
import logging
import socket
import typing

import anyio.abc
import httpcore
# Внутренний класс httpcore: им AnyIOBackend.connect_tcp оборачивает поток anyio. Пропадёт при обновлении — импорт
# упадёт при выкладке и в core/tests/test_tcp_mss.py, а не молча.
from httpcore._backends.anyio import AnyIOStream

from core.classes import tcp_info

log = logging.getLogger("asoplay.player_proxy")

_reported: set[str] = set()  # домены, у которых строка MSS уже была: одна на процесс на домен


async def connect(address: str, port: int, mss: int, host: str, local_address: str | None = None,
                  socket_options: typing.Iterable[typing.Any] | None = None) -> httpcore.AsyncNetworkStream:
    """Подключение к проверенному адресу address с TCP_MAXSEG mss до connect; host — имя для строки журнала,
    socket_options — как у httpcore, после соединения. Сбой — httpcore.ConnectError, как у прежнего слоя."""
    try:
        return AnyIOStream(await _open(address, port, mss, host, local_address, socket_options))
    except (OSError, ValueError) as exc:  # ValueError — from_socket: сокет уже не соединён (сброс сразу после connect)
        raise httpcore.ConnectError(str(exc) or type(exc).__name__) from exc


async def _open(address: str, port: int, mss: int, host: str, local_address: str | None,
                socket_options: typing.Iterable[typing.Any] | None) -> anyio.abc.SocketStream:
    """Сокет с TCP_MAXSEG, соединённый с address, — поток anyio. При любом сбое и отмене (срок слоя, снятые попытки
    happy eyeballs) сокет закрывается, пока его не забрал поток."""
    sock = socket.socket(socket.AF_INET6 if ipaddress.ip_address(address).version == 6 else socket.AF_INET,
                         socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        failed = _set_mss(sock, mss)
        if local_address:
            sock.bind((local_address, 0))
        sock.setblocking(False)
        await asyncio.get_running_loop().sock_connect(sock, (address, port))
        for option in socket_options or ():
            sock.setsockopt(*option)
        _report(sock, host, mss, failed)
        return await anyio.abc.SocketStream.from_socket(sock)
    except BaseException:
        sock.close()
        raise


def _set_mss(sock: socket.socket, mss: int) -> str | None:
    """TCP_MAXSEG до connect; не встал — причина для строки журнала, иначе None."""
    try:
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_MAXSEG, mss)
    except (OSError, AttributeError) as exc:  # Windows: WSAENOPROTOOPT 10042; нет константы — AttributeError
        return f"{type(exc).__name__} {getattr(exc, 'errno', '') or ''}".strip()
    return None


def _report(sock: socket.socket, host: str, mss: int, failed: str | None) -> None:
    """Строка журнала, одна на процесс на домен (две последние метки имени): хост, запрошенный MSS и advmss из
    TCP_INFO или почему TCP_MAXSEG не встал."""
    domain = ".".join(host.lower().rstrip(".").split(".")[-2:])
    if domain in _reported:
        return
    _reported.add(domain)
    if failed:
        log.info("player proxy tcp mss for %s: TCP_MAXSEG %d not set (%s), connected without it", host, mss, failed)
    else:
        log.info("player proxy tcp mss for %s: asked %d, %s", host, mss, tcp_info.advmss(sock))
