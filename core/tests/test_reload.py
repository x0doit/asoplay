"""
Замена процесса без простоя (core/worker.py, core/classes/drain.py, core/lifecycle.py, core/classes/vpn/bridge.py):
утверждения ядра к проверке (а) — то, чего не покажет сценарий на 8790. Обрыв: поток /player/, чей send ждёт буфера,
на cut() кончается UpstreamBodyBroke, а прочий ответ доводится; при уходе ответы — с «Connection: close». Люди:
«отпустил» — люди из hub.by_user с вкладками; «связь и задачи» нового процесса ждут последнего вернувшегося, не
дольше PEOPLE_WAIT. Картинка «via vpn» в окне без моста ждёт снятия запрета без места и без путей, потом идёт уже
через мост; запрет не снят — через WINDOW_WAIT, как без моста. Часы и паузы — подменные, без сети и базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import types
import unittest
from unittest.mock import patch

from starlette.responses import Response, StreamingResponse

from core import lifecycle, worker
from core.classes import image_proxy
from core.classes.drain import Drain
from core.classes.vpn import bridge as vpn_bridge
from core.functions import realtime
from core.modules.player.breaks import UpstreamBodyBroke
from core.tests.image_proxy.lib import MAL, PNG, ProxyCase, image

FOREVER = asyncio.Event  # событие, которое никто не ставит: ожидание без конца


def asked(path):
    """Запрос HTTP так, как его даёт uvicorn с httptools (spec_version 2.3: Starlette слушает отключение)."""
    return {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"}, "http_version": "1.1",
            "method": "GET", "scheme": "http", "path": path, "raw_path": path.encode(), "query_string": b"",
            "root_path": "", "headers": [], "server": ("127.0.0.1", 8790), "client": ("127.0.0.1", 50000)}


class Peer:
    """Соединение со стороны uvicorn: запрос без тела, отключения нет; send записывает, а с тела номер block ждёт
    буфера (write_paused) без конца."""

    def __init__(self, block=None):
        self.sent, self.block, self.waiting = [], block, asyncio.Event()
        self._asked = False

    async def receive(self):
        if not self._asked:
            self._asked = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await FOREVER().wait()

    async def send(self, message):
        self.sent.append(message)
        if message["type"] == "http.response.body" and len(self.sent) - 1 == self.block:
            self.waiting.set()
            await FOREVER().wait()


class Cut(unittest.IsolatedAsyncioTestCase):
    async def test_a_player_stream_waiting_for_the_buffer_breaks_and_other_responses_are_finished(self):
        theme_go = asyncio.Event()

        async def video():
            while True:
                yield b"v" * 1024
                await asyncio.sleep(0)

        async def theme():
            yield b"part1;"
            await theme_go.wait()
            yield b"part2"

        async def app(scope, receive, send):
            if scope["path"].startswith("/player/"):
                response = StreamingResponse(video(), media_type="video/mp4")
            elif scope["path"].startswith("/design/"):
                response = StreamingResponse(theme(), media_type="text/javascript")
            else:
                response = Response(b"{}", media_type="application/json")
            await response(scope, receive, send)

        drain, viewer, page, api = Drain(app, UpstreamBodyBroke), Peer(block=2), Peer(), Peer()
        stream = asyncio.create_task(drain(asked("/player/proxy"), viewer.receive, viewer.send))
        file = asyncio.create_task(drain(asked("/design/EDDAS/js/app.js"), page.receive, page.send))
        await viewer.waiting.wait()  # второй кусок видео ждёт, пока браузер прочтёт буфер
        while len(page.sent) < 2:
            await asyncio.sleep(0)
        drain.closing = True
        await drain(asked("/api/health"), api.receive, api.send)
        self.assertIn((b"connection", b"close"), api.sent[0]["headers"])
        self.assertEqual(drain.cut(), 1)  # обрывается только поток /player/
        with self.assertRaises(UpstreamBodyBroke):
            await stream
        theme_go.set()
        await file
        self.assertEqual(b"".join(m.get("body", b"") for m in page.sent[1:]), b"part1;part2")
        self.assertFalse(page.sent[-1].get("more_body", False))


class People(unittest.IsolatedAsyncioTestCase):
    def test_released_people_are_users_with_open_tabs(self):
        with patch.object(realtime.hub, "by_user", {5: {1, 2}, 6: set(), 7: {3}}):
            self.assertEqual(lifecycle.people(), {5: 2, 7: 1})

    async def test_link_and_tasks_wait_for_the_last_person_back_but_not_longer_than_people_wait(self):
        tenths, back, started = [0], {}, []  # часы — в десятых долях секунды: без накопления ошибки 0.1

        def now():
            return tenths[0] / 10

        async def pause(seconds):
            tenths[0] += round(seconds * 10)

        async def link_and_tasks():
            started.append((now(), sorted(life.people())))

        life = types.SimpleNamespace(people=lambda: {uid: 1 for uid, at in back.items() if at <= now()},
                                     link_and_tasks=link_and_tasks)
        child = types.SimpleNamespace(_life=life)
        with patch.object(worker, "time", types.SimpleNamespace(monotonic=now)), \
                patch.object(worker, "asyncio", types.SimpleNamespace(sleep=pause)):
            back.update({5: 0.3, 7: 0.6})
            await worker.ChildServer._link(child, {5: 2, 7: 1})
            tenths[0], back = 0, {9: 99.0}
            await worker.ChildServer._link(child, {9: 1})
            tenths[0] = 0
            await worker.ChildServer._link(child, {})
        self.assertEqual(started, [(0.6, [5, 7]), (worker.PEOPLE_WAIT, []), (0.0, [])])


class ImageWindow(ProxyCase):
    def setUp(self):
        super().setUp()
        self.panel(("myanimelist.net", "vpn"))
        self.direct.answers[MAL] = self.vpn.answers[MAL] = image
        self.polls, self.during = [], []
        self.lift_at = None
        for item in (patch.object(vpn_bridge, "banned", True),
                     patch.object(vpn_bridge, "asyncio", types.SimpleNamespace(sleep=self.poll))):
            item.start()
            self.addCleanup(item.stop)

    async def poll(self, seconds):
        """Опрос запрета: что уже ушло наверх и сколько мест занято; на опросе lift_at — мост поднят, запрет снят."""
        self.polls.append(seconds)
        self.during.append((list(self.direct.seen), list(self.vpn.seen), image_proxy.slots._busy))
        if len(self.polls) == self.lift_at:
            self.bridge_on, vpn_bridge.banned = True, False
        await asyncio.sleep(0)

    async def test_a_via_vpn_picture_waits_without_a_slot_and_then_goes_through_the_bridge(self):
        self.lift_at = 3
        self.assertEqual((await self.get()).body, PNG)
        self.assertEqual(self.during, [([], [], 0)] * 3)
        self.assertEqual((self.direct.seen, self.vpn.seen), ([], [MAL]))

    async def test_without_the_lift_it_goes_after_window_wait_as_without_the_bridge(self):
        self.assertEqual((await self.get()).body, PNG)
        self.assertEqual(len(self.polls), round(vpn_bridge.WINDOW_WAIT / vpn_bridge.POLL))
        self.assertEqual((self.direct.seen, self.vpn.seen), ([MAL], []))


if __name__ == "__main__":
    unittest.main()
