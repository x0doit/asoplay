"""
Общее для частей раздела запросов наружу: бюджет попытки без часов (Budget) и апстрим, который молчит (silent).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/proxy_resilience: вход (core/tests/test_proxy_resilience.py) собирает части по порядку, эту — нет:
в ней нет проверок.

Контракт Budget — что он подменяет у core/classes/http_cache.py и что оставляет настоящим:
    - подменяются только ссылки самого http_cache — patch.object(http_cache, "time", b.time) и
      patch.object(http_cache, "asyncio", b.asyncio); у b.time своё только monotonic, у b.asyncio — wait_for и sleep,
      всё прочее (time.time, asyncio.create_task, shield, Event…) идёт в настоящие модули;
    - настоящими остаются часы цикла событий и всё, что импортирует time и asyncio само: паузы хоста
      (core/classes/upstream_pause.py, _paused), http, disk_cache;
    - wait_for не ждёт: записывает срок в waits, закрывает ожидаемое, не запустив его (запрос к апстриму не уходит),
      сдвигает часы на этот срок и бросает TimeoutError — апстрим не ответил за попытку;
    - sleep записывает паузу в sleeps, сдвигает часы на неё и отдаёт ход циклу (sleep(0));
    - часы бюджета идут от нуля: от настоящего monotonic (~10⁵ с) округление давало (x + 0.03) − x чуть меньше 0.03,
      остаток бюджета выходил +2.7e-14 и код уходил на повтор; от нуля остаток считается точно.
"""
import asyncio
import time


class Budget:
    """Часы и asyncio для http_cache по контракту выше; waits — сроки wait_for, sleeps — паузы, now — часы."""

    def __init__(self):
        self.now, self.waits, self.sleeps = 0.0, [], []
        self.time, self.asyncio = _Time(self), _Asyncio(self)


class _Time:
    """time для модуля: monotonic — часы бюджета, остальное — настоящий time."""

    def __init__(self, budget):
        self._budget = budget

    def __getattr__(self, name):
        return getattr(time, name)

    def monotonic(self):
        return self._budget.now


class _Asyncio:
    """asyncio для модуля: wait_for и sleep — по бюджету, остальное — настоящий asyncio."""

    def __init__(self, budget):
        self._budget = budget

    def __getattr__(self, name):
        return getattr(asyncio, name)

    async def wait_for(self, aw, timeout):
        self._budget.waits.append(timeout)
        aw.close()
        self._budget.now += timeout
        raise TimeoutError

    async def sleep(self, delay, *args):
        self._budget.sleeps.append(delay)
        self._budget.now += delay
        await asyncio.sleep(0)


async def silent(*args, **kwargs):
    """Апстрим, который не отвечает вовсе."""
    await asyncio.Event().wait()
