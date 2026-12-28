"""
Строка TCP_INFO, когда рукопожатие TLS прокси плеера не уложилось в срок попытки.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Сетевой слой (core/classes/http_public.py) зовёт tls_stall, пока сокет открыт: getsockopt(TCP_INFO) отдаёт состояние
соединения у ядра Linux — повторы, неподтверждённое, что пришло, rtt, mss, pmtu, пакеты не по порядку. Смещения полей —
struct tcp_info из include/uapi/linux/tcp.h ядра 6.8. Поле, которого ядро не вернуло (у старого ядра структура короче),
не печатается; время в мкс печатается в мс. Строку пишет sink, его ставит клиент плеера: строка раз в минуту на хост,
не больше 30 в минуту, пропущенные — счётом. Без TCP_INFO (Windows) строки нет; чтение не удалось — строка с типом
ошибки. Ни чтение, ни запись строки запрос не ломают. advmss — то же чтение для строки MSS подключения к хостам Kodik
(core/classes/tcp_mss.py): объявленный MSS и метки времени.
"""
from __future__ import annotations

import socket
import struct
import typing

# Пишет строку: хост и текст. Ставит клиент плеера (core/modules/player/client.py); без него строки нет.
sink: typing.Callable[[str, str], None] | None = None

SIZE = 248  # sizeof(struct tcp_info), ядро 6.8
# Имя в строке, смещение, формат struct (порядок байт — машины), делитель: мкс → мс
_FIELDS = (
    ("state", 0, "B", 1), ("ca_state", 1, "B", 1), ("retransmits", 2, "B", 1), ("probes", 3, "B", 1),
    ("backoff", 4, "B", 1), ("rto_ms", 8, "I", 1000), ("snd_mss", 16, "I", 1), ("rcv_mss", 20, "I", 1),
    ("unacked", 24, "I", 1), ("lost", 32, "I", 1), ("retrans", 36, "I", 1), ("last_data_recv_ms", 52, "I", 1),
    ("pmtu", 60, "I", 1), ("rtt_ms", 68, "I", 1000), ("rttvar_ms", 72, "I", 1000), ("snd_cwnd", 80, "I", 1),
    ("total_retrans", 100, "I", 1), ("bytes_acked", 120, "Q", 1), ("bytes_received", 128, "Q", 1),
    ("segs_out", 136, "I", 1), ("segs_in", 140, "I", 1), ("data_segs_in", 152, "I", 1),
    ("rcv_ooopack", 224, "I", 1), ("total_rto", 240, "H", 1),
)
# Для строки MSS (core/classes/tcp_mss.py): tcpi_advmss и tcpi_options с битом TCPI_OPT_TIMESTAMPS
_ADVMSS_AT, _OPTIONS_AT, _OPT_TIMESTAMPS = 84, 5, 1


def tls_stall(sock: typing.Any, host: str) -> None:
    """Рукопожатие TLS с host не уложилось в срок: строка о сокете sock, пока он открыт. Ничего не бросает."""
    if not hasattr(socket, "TCP_INFO"):
        return
    try:
        raw: bytes | Exception = sock.getsockopt(socket.IPPROTO_TCP, socket.TCP_INFO, SIZE)
    except Exception as exc:  # noqa: BLE001 — сокета нет или чтение не поддержано: строка скажет чем
        raw = exc
    _report(raw, host)


def advmss(sock: typing.Any) -> str:
    """«advmss=N timestamps=on|off»: MSS, который сокет объявил в SYN, за вычетом опций, и согласованы ли метки
    времени (с ними на опцию уходят 12 байт). Без TCP_INFO — «no tcp_info», чтение не удалось — с типом ошибки.
    Ничего не бросает."""
    if not hasattr(socket, "TCP_INFO"):
        return "no tcp_info"
    try:
        raw = sock.getsockopt(socket.IPPROTO_TCP, socket.TCP_INFO, SIZE)
        value = struct.unpack_from("=I", raw, _ADVMSS_AT)[0]
        return f"advmss={value} timestamps={'on' if raw[_OPTIONS_AT] & _OPT_TIMESTAMPS else 'off'}"
    except Exception as exc:  # noqa: BLE001 — строка журнала не ломает подключение
        return f"no tcp_info: {type(exc).__name__}"


def _report(raw: bytes | Exception, host: str) -> None:
    """Строка через sink: поля struct tcp_info, что целиком есть в raw, или чем кончилось чтение. Ничего не бросает."""
    try:
        if sink is not None:
            sink(host, f"no tcp_info: {type(raw).__name__}" if isinstance(raw, Exception) else _fields(raw))
    except Exception:  # noqa: BLE001 — строка журнала не ломает запрос; её сверяет прогон на подставных байтах
        pass


def _fields(raw: bytes) -> str:
    """«имя=значение» через пробел — для полей, что целиком есть в raw."""
    out = []
    for name, at, kind, div in _FIELDS:
        if at + struct.calcsize("=" + kind) <= len(raw):
            value = struct.unpack_from("=" + kind, raw, at)[0]
            out.append(f"{name}={value}" if div == 1 else f"{name}={round(value / div, 1):g}")
    return " ".join(out)
