"""
Ожидания модуля на asyncio без часов: Waits подменяет у модуля ссылку на asyncio и записывает срок каждого wait_for,
а ждёт по-настоящему. Признак «ждал вот так» вместо «ответил быстрее X секунд»; потоки — core/tests/thread_waits.py.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

    waits = Waits()                      # или Waits(expire=True)
    with mock.patch.object(module, "asyncio", waits): …
    waits.asked — сроки wait_for по порядку

Остальное — настоящий asyncio. expire=True: срок истекает сразу — ожидаемое закрыто, не запущено, TimeoutError, как у
Budget (core/tests/proxy_resilience/lib.py). Чего Waits не видит: sleep, asyncio.timeout и ожидания не через asyncio
модуля. Их ловят признаки самой проверки — кончил ли код за заданное число шагов цикла — и её страховка с пределом.

Timers — то же для отложенных вызовов: get_running_loop() модуля отдаёт настоящий цикл в обёртке, её call_later,
call_at и call_soon ставят настоящий вызов и пишут его в calls (cb, args, ручка, сработал ли); sleep пишет срок в
slept и спит по-настоящему. Других методов цикла обёртка не даёт: понадобится новый — AttributeError, а не тихий
пропуск. Чего Timers не видит: вызовы мимо asyncio модуля (чужим модулем, циклом, взятым иначе), задачи и потоки.

    timers = Timers()
    with mock.patch.object(module, "asyncio", timers): …
    timers.calls — отложенные вызовы по порядку, timers.slept — сроки sleep
"""
import asyncio
from types import SimpleNamespace


class Waits:
    """asyncio модуля: wait_for записывает срок в asked и ждёт по-настоящему (или срок истекает сразу), остальное —
    настоящий asyncio."""

    def __init__(self, expire=False):
        self.asked, self._expire = [], expire  # expire: срок истекает сразу — ожидаемое закрыто, TimeoutError

    def __getattr__(self, name):
        return getattr(asyncio, name)

    def wait_for(self, aw, timeout):
        self.asked.append(timeout)
        if self._expire:
            aw.close()
            raise TimeoutError
        return asyncio.wait_for(aw, timeout)


class Timers:
    """asyncio модуля: отложенные вызовы его цикла записаны в calls, сроки sleep — в slept; всё идёт по-настоящему,
    остальное — настоящий asyncio."""

    def __init__(self):
        self.calls, self.slept = [], []

    def __getattr__(self, name):
        return getattr(asyncio, name)

    def get_running_loop(self):
        return _Loop(asyncio.get_running_loop(), self.calls)

    async def sleep(self, delay, result=None):
        self.slept.append(delay)
        return await asyncio.sleep(delay, result)


class _Loop:
    """Цикл для модуля: настоящий; отложенный вызов записан — cb, args, ручка, сработал ли; время — его."""

    def __init__(self, loop, calls):
        self._loop, self._calls = loop, calls

    def _keep(self, schedule, cb, args):
        call = SimpleNamespace(cb=cb, args=args, handle=None, fired=False)

        def fire():
            try:
                cb(*args)
            finally:
                call.fired = True
        call.handle = schedule(fire)
        self._calls.append(call)
        return call.handle

    def call_later(self, delay, cb, *args):
        return self._keep(lambda fire: self._loop.call_later(delay, fire), cb, args)

    def call_at(self, when, cb, *args):
        return self._keep(lambda fire: self._loop.call_at(when, fire), cb, args)

    def call_soon(self, cb, *args):
        return self._keep(self._loop.call_soon, cb, args)

    def time(self):
        return self._loop.time()
