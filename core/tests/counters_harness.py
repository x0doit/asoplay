"""
Общая обвязка проверок колокольчика (test_social_counters*.py): хаб без сети, поддельный GET соцсети, своё состояние
модуля на каждую проверку, вход через соцсеть включён. Не раздел проверок (run.py берёт только test_*.py).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import faulthandler
import threading
import time
import unittest
from collections import OrderedDict
from types import SimpleNamespace
from unittest.mock import patch

from core.classes import as_health, as_sessions
from core.functions import session_counters, session_me, social_counters as counters
from core.tests.async_waits import Timers

WAIT = 30.0  # секунд на признак и затишье (until, idle): сторож провала, на зелёном прогоне он не ждёт (З19)
HOLD = 40.0  # фоновые сторожа — круг (spawn) и ворота запроса: дольше WAIT, чтобы первой отказала проверка
LIMIT = 60  # секунд на одну проверку: дольше — значит зависла (faulthandler — последний сторож, выше всех)
N1 = {"messages": 2, "notifications": 5, "friend_requests": 1, "balance": 900}
N2 = {"messages": 0, "notifications": 6, "friend_requests": 1}


class Hub:
    """Хаб без сети: вкладки, отправленные кадры, фоновые задачи."""

    def __init__(self):
        # tasks — сильные ссылки на задачи spawn: цикл держит задачи слабыми, без них задача может пропасть до конца
        self.by_user, self.conns, self.sent, self.tasks = {}, {}, [], []

    def tab(self, user_id, cid, session=None):
        """Вкладка в хабе, как после hub.join — без counters.joined."""
        self.conns[cid] = SimpleNamespace(id=cid, user_id=user_id, session=session or f"s{user_id}", ip="203.0.113.7",
                                          ws=SimpleNamespace(headers={"user-agent": "Firefox"}))
        self.by_user.setdefault(user_id, set()).add(cid)
        return self.conns[cid]

    async def join(self, user_id, cid, session=None):
        """Вкладка подключилась, как в ws_endpoint: join, joined до первого await, потом hello и greet."""
        conn = self.tab(user_id, cid, session)
        counters.joined(self, conn)
        await counters.greet(self, conn)
        return conn

    def close(self, cid):
        """Вкладка закрылась, как в ws_endpoint: leave, потом left."""
        conn = self.conns.pop(cid)
        self.by_user[conn.user_id].discard(cid)
        if not self.by_user[conn.user_id]:
            del self.by_user[conn.user_id]
        counters.left(self, conn.user_id)

    async def send(self, conn, frame):
        self.sent.append((conn.id, frame))

    async def _to_people(self, user_ids, frame):
        for uid in user_ids:
            for cid in sorted(self.by_user.get(uid, ())):
                self.sent.append((cid, frame))

    def spawn(self, coro, limit=HOLD):
        """Фоновая задача со своим сроком: круг без конца (потерянный return) падает за секунды, а не вешает прогон.
        Имя задачи — имя корутины: в отказе idle видно, что висит."""
        self.tasks.append(asyncio.ensure_future(asyncio.wait_for(coro, limit)))
        self.tasks[-1].set_name(coro.__qualname__)


class Limit:
    """counters._limit для проверки предела: настоящий asyncio.Semaphore, вход записан до захвата места."""

    def __init__(self, places):
        self.places, self.entered = asyncio.Semaphore(places), 0

    async def __aenter__(self):
        self.entered += 1
        await self.places.acquire()

    async def __aexit__(self, *exc):
        self.places.release()


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # Сторож вне цикла событий: зависшая проверка (круг без конца глушит и таймеры asyncio) печатает стек и роняет
        # процесс раздела за LIMIT секунд — run.py видит сбой, а не ждёт вечно
        faulthandler.dump_traceback_later(LIMIT, exit=True)
        self.addCleanup(faulthandler.cancel_dump_traceback_later)
        self.hub, self.calls, self.answers, self.times = Hub(), [], [], []
        self.timers = Timers()  # отложенные вызовы и сон social_counters — для idle
        self.gate = None  # threading.Event: запрос ждёт, пока проверка не отпустит
        self.inside, self.most = [0], [0]  # запросов в пути сейчас и больше всего разом
        lock = threading.Lock()

        def get(session, path, ip, agent, *, final=(), pause=True):
            with lock:
                self.calls.append((session, path, ip, agent))
                self.times.append(time.monotonic())
                self.inside[0] += 1
                self.most[0] = max(self.most[0], self.inside[0])
            try:
                if self.gate is not None:
                    self.gate.wait(HOLD)
                answer = self.answers.pop(0) if self.answers else N1
                if isinstance(answer, Exception):
                    raise answer
                return answer
            finally:
                with lock:
                    self.inside[0] -= 1
        for item in (patch.object(counters, "asyncio", self.timers),
                     patch.object(counters, "_memory", OrderedDict()), patch.object(counters, "_pending", set()),
                     patch.object(counters, "_running", set()), patch.object(counters, "_epoch", {}),
                     patch.object(session_counters, "_refused", {}), patch.object(counters, "_timers", {}),
                     patch.object(counters, "_reask", {}), patch.object(counters, "_due", {}),
                     patch.object(counters, "_retrying", [False]), patch.object(counters, "_limit", asyncio.Semaphore(4)),
                     patch.object(counters, "DELAY", 0.01), patch.object(counters, "RETRY", 0.02),
                     patch.object(session_counters, "REASK", 0.05), patch.object(session_counters, "_failing", {}),
                     patch.object(session_counters, "BACKOFF", 0.02), patch.object(session_counters, "BACKOFF_MAX", 0.16),
                     patch.object(as_health, "_down_until", [0.0]), patch.object(session_me, "_paused", {}),
                     patch.object(as_sessions, "enabled", return_value=True),
                     patch.object(session_me, "get", side_effect=get)):
            item.start()
            self.addCleanup(item.stop)
        # Ворота открыть до снятия подмен (очистка идёт в обратном порядке): иначе запрос, упавшей проверкой
        # оставленный в gate.wait(HOLD), держит пул потоков, и закрытие цикла ждёт его до HOLD с
        self.addCleanup(lambda: self.gate and self.gate.set())

    def frames(self, cid=None):
        return [frame for to, frame in self.hub.sent if cid is None or to == cid]

    async def until(self, sign, limit=WAIT, why=None):
        """Ждать признак sign() не дольше limit секунд, отдавая ход циклу: под нагрузкой машины догон и отступ приходят
        позже, чем по часам проверки (З19). Не дождались — провал с тем, что видно сейчас; why() — что признаку не
        хватило, словами места."""
        deadline = time.monotonic() + limit
        while not sign():
            if time.monotonic() > deadline:
                lack = f" ({why()})" if why else ""
                self.fail(f"no sign in {limit} s{lack}: calls {len(self.calls)}, frames {self.frames()}")
            await asyncio.sleep(0.01)

    async def idle(self, pending_ok=None, limit=WAIT):
        """Ждать, пока social_counters затихнет: каждый его отложенный вызов сработал или отменён, у цикла нет задач,
        кроме самой проверки, и догон не идёт. Ответ — ещё ждущие вызовы pending_ok: им можно (нарочный переспрос),
        их число проверяет место. Задачи модуль ставит только через hub.spawn, а видно все задачи цикла — и сырые.
        Не видит: потоки, которых не ждёт ни одна задача, таймеры других модулей и вызовы мимо counters.asyncio.
        Не затих за limit секунд — провал со списком того, что ждёт: вызовы (cb и срок), задачи, догон."""
        loop, me, deadline = asyncio.get_running_loop(), asyncio.current_task(), time.monotonic() + limit
        while True:
            allowed, busy = [], []
            for call in self.timers.calls:
                if not call.fired and not call.handle.cancelled():
                    (allowed if pending_ok is not None and call.cb is pending_ok else busy).append(call)
            tasks = [task for task in asyncio.all_tasks() if task is not me]
            if not busy and not tasks and not counters._retrying[0]:
                return allowed
            if time.monotonic() > deadline:
                due = [(getattr(c.cb, "__name__", repr(c.cb)),
                        round(c.handle.when() - loop.time(), 2) if hasattr(c.handle, "when") else "soon") for c in busy]
                self.fail(f"not idle in {limit} s: calls {due}, tasks {[t.get_name() for t in tasks]}, "
                          f"retrying {counters._retrying[0]}")
            await asyncio.sleep(0.01)

    def expire(self, call):
        """Срок отложенного вызова call (_ask, _kick) «вышел» по слову проверки, а не часов (З19): сроки его человека
        в session_counters — отступ и отказы — уже в прошлом, настоящий таймер снят, вызов сделан сейчас, как сделал
        бы цикл."""
        user_id = call.args[-1]  # _ask(hub, user_id), _kick(hub, user_id)
        if user_id in session_counters._failing:
            session_counters._failing[user_id] = (session_counters._failing[user_id][0], 0.0)
        for session in session_counters._refused.get(user_id, {}):
            session_counters._refused[user_id][session] = 0.0
        call.handle.cancel()
        call.fired = True
        call.cb(*call.args)
