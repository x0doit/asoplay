"""
Фильтр «uvicorn.error» для обрывов источника (core/modules/player/breaks.py): снимает запись, только если её
исключение — UpstreamBodyBroke (isinstance, не имя) или группа, все листья которой — UpstreamBodyBroke; записи без
исключения, чужие классы и смешанные группы проходят. Ставит его core/__main__.py до uvicorn.run, один раз и только на
«uvicorn.error»; настройка журнала uvicorn его не снимает.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/player_breaks: вход (core/tests/test_player_breaks.py) собирает части по порядку.
"""
import asyncio
import io
import logging
import unittest
from unittest.mock import patch

import httpx
import uvicorn

from core import __main__ as entry
from core.modules.player import breaks
from core.modules.player.breaks import UpstreamBodyBroke

UVICORN_ERROR = logging.getLogger("uvicorn.error")


def record(exc=None):
    """Запись, как её пишет uvicorn на исключение приложения: logger.error(msg, exc_info=exc)."""
    return logging.LogRecord("uvicorn.error", logging.ERROR, __file__, 1, "Exception in ASGI application\n", None,
                             None if exc is None else (type(exc), exc, exc.__traceback__))


def passes(exc=None):
    """Пропускает ли фильтр запись с исключением exc."""
    return breaks.BodyBreakFilter().filter(record(exc))


class Filter(unittest.TestCase):
    def test_a_break_and_groups_of_breaks_only_are_dropped(self):
        for exc in (UpstreamBodyBroke("ReadTimeout after 53061 bytes"),
                    ExceptionGroup("g", [UpstreamBodyBroke("a"), UpstreamBodyBroke("b")]),
                    ExceptionGroup("g", [UpstreamBodyBroke("a"), ExceptionGroup("inner", [UpstreamBodyBroke("b")])]),
                    BaseExceptionGroup("g", [UpstreamBodyBroke("a")])):
            with self.subTest(exc=repr(exc)):
                self.assertFalse(passes(exc))

    def test_other_classes_mixed_groups_and_records_without_an_exception_pass(self):
        same_name = type("UpstreamBodyBroke", (Exception,), {})  # то же имя, другой класс: сверка по классу
        for exc in (httpx.ReadTimeout("timed out"), httpx.RemoteProtocolError("peer closed connection"),
                    RuntimeError("Response content shorter than Content-Length"), same_name("a"),
                    ExceptionGroup("g", [UpstreamBodyBroke("a"), ValueError("b")]),
                    ExceptionGroup("g", [UpstreamBodyBroke("a"), ExceptionGroup("inner", [KeyError("b")])]),
                    BaseExceptionGroup("g", [UpstreamBodyBroke("a"), asyncio.CancelledError()])):
            with self.subTest(exc=repr(exc)):
                self.assertTrue(passes(exc))
        self.assertTrue(passes())  # «Started server process» и прочее без исключения
        empty = record()
        empty.exc_info = (None, None, None)
        self.assertTrue(breaks.BodyBreakFilter().filter(empty))

    def test_a_break_as_the_cause_of_another_exception_passes(self):
        try:
            try:
                raise UpstreamBodyBroke("a")
            except UpstreamBodyBroke as inner:
                raise RuntimeError("something else") from inner
        except RuntimeError as exc:
            self.assertTrue(passes(exc))


class Install(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(UVICORN_ERROR, "filters", []))

    def test_install_puts_one_filter_on_uvicorn_error_only(self):
        breaks.install()
        breaks.install()
        self.assertEqual([type(f) for f in UVICORN_ERROR.filters], [breaks.BodyBreakFilter])
        for name in ("", "uvicorn", "uvicorn.access", "asoplay.player_proxy"):
            with self.subTest(logger=name or "root"):
                self.assertFalse(any(isinstance(f, breaks.BodyBreakFilter) for f in logging.getLogger(name).filters))

    def test_main_puts_it_before_uvicorn_and_uvicorn_keeps_it(self):
        seen = []

        def run(app, **kwargs):  # что делает uvicorn.run до первого запроса: Config — с его настройкой журнала
            seen.append([type(f) for f in UVICORN_ERROR.filters])
            with patch("sys.stdout", io.StringIO()), patch("sys.stderr", io.StringIO()):
                uvicorn.Config(app, log_level=kwargs.get("log_level"))
            seen.append(UVICORN_ERROR.filter(record(UpstreamBodyBroke("a"))) is False)  # снята и после настройки

        with patch.object(entry.uvicorn, "run", run):
            entry.main()
        self.assertEqual(seen, [[breaks.BodyBreakFilter], True])


if __name__ == "__main__":
    unittest.main()
