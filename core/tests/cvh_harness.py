"""
Общее для проверок кадра CVH без видео серии (test_cvh_check, test_cvh_dubs): подставной API CVH, растяжка клиента
плеера, сброс памяти проверки и следующих плееров.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Сеть не трогается: ответы API CVH подставлены в player_client._send.
"""
import asyncio
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from core.functions import sources as source_registry  # у проверок есть свои переменные sources
from core.modules.player import client as player_client, cvh_check

CVH = "https://ru.yummyani.me/iframeCVH.html?dubbing_code=AnilibriaTV&anime_id=4224&episode=2"
KODIK = "https://kodikplayer.com/serial/4224/abc/720p"
BOGUS = {"content-type": "application/json; charset=bogus"}  # чужая кодировка: LookupError при разборе ответа


def trip_player_client():
    """Растяжка для setUpModule: клиент плеера без подмены — AssertionError, а не выход в сеть."""
    trip = patch.object(player_client, "_get_client",
                        AsyncMock(side_effect=AssertionError("клиент плеера без подмены")))
    trip.start()
    unittest.addModuleCleanup(trip.stop)


def playlist(*items):
    """Тело ответа API плейлиста CVH с записями items."""
    return {"items": list(items)}


class Api:
    """Подставной API CVH: на любой запрос — status с телом body (raw — сырые байты, headers — заголовки ответа) после
    паузы hang секунд; error — исключение вместо ответа; запросы — в calls (адрес и заголовки)."""

    def __init__(self, status=200, body=None, raw=None, hang=0.0, headers=None, error=None):
        self.status, self.body, self.raw, self.hang, self.headers, self.error = status, body, raw, hang, headers, error
        self.calls = []

    async def send(self, method, url, **kwargs):
        """Ответ на запрос клиента плеера."""
        self.calls.append((url, kwargs.get("headers") or {}))
        if self.hang:
            await asyncio.sleep(self.hang)
        if self.error is not None:
            raise self.error
        request = httpx.Request(method, url)
        if self.raw is not None or self.status == 204:
            return httpx.Response(self.status, content=self.raw or b"", headers=self.headers, request=request)
        return httpx.Response(self.status, json=self.body if self.body is not None else {}, request=request)


async def guard(source, op, awaitable, timeout):
    """Шаг своего источника сразу, без счёта сбоев."""
    return await awaitable


class Base(unittest.IsolatedAsyncioTestCase):
    """Каждая проверка — с пустой памятью проверки CVH и без следующих плееров."""

    def setUp(self):
        for state in (cvh_check._seen, cvh_check._flight, source_registry._NEXT):
            state.clear()
            self.addCleanup(state.clear)

    async def check(self, api, url=CVH):
        """Сыграет ли кадр url серию — на подставном API api."""
        with patch.object(player_client, "_send", AsyncMock(side_effect=api.send)):
            return await cvh_check.has_video(url)
