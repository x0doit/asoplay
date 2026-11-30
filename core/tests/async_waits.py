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
"""
import asyncio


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
