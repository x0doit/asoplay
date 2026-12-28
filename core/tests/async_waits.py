"""
Ожидания модуля на asyncio без часов: Waits подменяет у модуля ссылку на asyncio и записывает срок каждого wait_for,
а ждёт по-настоящему. Признак «ждал вот так» вместо «ответил быстрее X секунд»; потоки — core/tests/thread_waits.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

    waits = Waits()                      # или Waits(expire=True)
    with mock.patch.object(module, "asyncio", waits): …
    waits.asked — сроки wait_for по порядку

Остальное — настоящий asyncio. expire=True: срок истекает сразу — ожидаемое закрыто, не запущено, TimeoutError, как у
Budget (core/tests/proxy_resilience/lib.py). Чего Waits не видит: sleep, asyncio.timeout и ожидания не через asyncio
модуля. Их ловят признаки самой проверки — кончил ли код за заданное число шагов цикла — и её страховка с пределом.

Timers — то же для отложенных вызовов: get_running_loop() модуля отдаёт настоящий цикл в обёртке, её call_later,
call_at и call_soon ставят настоящий вызов и пишут его в calls (cb, args, delay — на сколько отложен, ручка,
сработал ли); sleep пишет срок в slept и спит по-настоящему, пока срок не выйдет или сон не оборвёт cut(). Других
методов цикла обёртка не даёт: понадобится новый — AttributeError, а не тихий пропуск. Чего Timers не видит: вызовы
мимо asyncio модуля (чужим модулем, циклом, взятым иначе), задачи и потоки.

    timers = Timers()
    with mock.patch.object(module, "asyncio", timers): …
    timers.calls — отложенные вызовы по порядку, timers.slept — сроки sleep
    timers.cut() — срок «вышел» по слову проверки, а не часов: каждый идущий сейчас сон модуля кончается на
    ближайшем шаге цикла; ответ — сколько снов оборвано; сон, начатый после, ждёт свой срок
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
    """asyncio модуля: отложенные вызовы его цикла записаны в calls, сроки sleep — в slept; всё идёт по-настоящему
    (сон обрывает cut()), остальное — настоящий asyncio."""

    def __init__(self):
        self.calls, self.slept, self._sleeping = [], [], []

    def __getattr__(self, name):
        return getattr(asyncio, name)

    def get_running_loop(self):
        return _Loop(asyncio.get_running_loop(), self.calls)

    async def sleep(self, delay, result=None):
        """Как asyncio.sleep — будущее и настоящий таймер на срок; срок записан, а будущее будит и cut()."""
        self.slept.append(delay)
        loop = asyncio.get_running_loop()
        woken = loop.create_future()
        timer = loop.call_later(delay, _wake, woken)
        self._sleeping.append(woken)
        try:
            await woken
        finally:
            timer.cancel()
            self._sleeping.remove(woken)
        return result

    def cut(self):
        """Оборвать каждый идущий сейчас сон: его срок «вышел» по слову проверки. Ответ — сколько снов оборвано."""
        woken = [future for future in self._sleeping if not future.done()]
        for future in woken:
            future.set_result(None)
        return len(woken)


def _wake(future):
    """Срок сна вышел: разбудить, если сон ещё не разбужен (cut) и не отменён."""
    if not future.done():
        future.set_result(None)


class _Loop:
    """Цикл для модуля: настоящий; отложенный вызов записан — cb, args, delay, ручка, сработал ли; время — его."""

    def __init__(self, loop, calls):
        self._loop, self._calls = loop, calls

    def _keep(self, schedule, cb, args, delay):
        call = SimpleNamespace(cb=cb, args=args, delay=delay, handle=None, fired=False)

        def fire():
            try:
                cb(*args)
            finally:
                call.fired = True
        call.handle = schedule(fire)
        self._calls.append(call)
        return call.handle

    def call_later(self, delay, cb, *args):
        return self._keep(lambda fire: self._loop.call_later(delay, fire), cb, args, delay)

    def call_at(self, when, cb, *args):
        return self._keep(lambda fire: self._loop.call_at(when, fire), cb, args, when - self._loop.time())

    def call_soon(self, cb, *args):
        return self._keep(self._loop.call_soon, cb, args, 0.0)

    def time(self):
        return self._loop.time()
