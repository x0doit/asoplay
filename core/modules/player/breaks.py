"""
Прокси плеера, часть: обрыв тела источника посреди начатого ответа.

Автор: Чепела Даниэль Максимович.

Источник оборвал видео, когда заголовки зрителю уже ушли (stream_body в fetch.py): строку в журнал пишет
_log_stream_break («upstream broke mid-body for» — хост, сколько байт отдано, тип), а зрителю обрыв уходит как есть:
соединение закрывается, плеер повторяет запрос с Range. Закончить начатый ответ без исключения uvicorn 0.54 не умеет —
он пишет на него ERROR «Exception in ASGI application» с трассой. Поэтому stream_body кончает такой ответ исключением
UpstreamBodyBroke, а BodyBreakFilter на логгере «uvicorn.error» снимает ровно эти записи. Ставит его core/worker.py
до uvicorn.Config (install).
"""
from __future__ import annotations

import logging


class UpstreamBodyBroke(Exception):
    """Источник оборвал тело посреди начатого ответа; строка об этом в журнале уже есть (_log_stream_break)."""


def _only_breaks(exc: BaseException) -> bool:
    """exc — UpstreamBodyBroke или группа, все листья которой (и во вложенных группах) — UpstreamBodyBroke."""
    if isinstance(exc, BaseExceptionGroup):
        return all(_only_breaks(inner) for inner in exc.exceptions)
    return isinstance(exc, UpstreamBodyBroke)


class BodyBreakFilter(logging.Filter):
    """Фильтр логгера «uvicorn.error»: снимает запись, только если её исключение (exc_info) — UpstreamBodyBroke или
    группа из одних UpstreamBodyBroke. Почему: uvicorn пишет ERROR с трассой на каждый начатый и не досланный ответ, а
    обрыв источника посреди видео — обычный путь (плеер повторит запрос с Range), и строка о нём уже есть — INFO
    «upstream broke mid-body for» с минутным пределом на хост. Записи без исключения, другие исключения и смешанные
    группы проходят: это то, чего мы не ждём."""

    def filter(self, record: logging.LogRecord) -> bool:
        """False — снять запись обрыва; всё прочее — пропустить."""
        exc = record.exc_info[1] if record.exc_info else None
        return exc is None or not _only_breaks(exc)


def install() -> None:
    """Поставить BodyBreakFilter на logging.getLogger("uvicorn.error") — один раз."""
    logger = logging.getLogger("uvicorn.error")
    if not any(isinstance(f, BodyBreakFilter) for f in logger.filters):
        logger.addFilter(BodyBreakFilter())
