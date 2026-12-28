"""
Ожидания модуля с потоками без часов: Waits подменяет у модуля ссылки на threading и time и записывает каждое
ожидание — wait у событий из Event() и условий из Condition(), sleep. Ждёт он по-настоящему: признак «ожиданий нет»
вместо «ответил быстрее X секунд».

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

    waits = Waits()
    with patch.object(module, "threading", waits.threading), patch.object(module, "time", waits.time): …
    waits.asked — (имя потока, срок) по порядку; срок None — без срока

Контракт:
    - два объекта, как Budget и Steps в core/tests/proxy_resilience/lib.py: у waits.threading своё только Event и
      Condition, у waits.time — только sleep; остальное — из настоящего threading и настоящего time соответственно,
      без перехода между ними: опечатка вроде threading.monotonic() и под подменой падает, как на проде;
    - asked общий для обоих, у каждой записи — имя потока, в котором ждали: проверка смотрит только свой поток;
    - чего Waits не видит: acquire у любых блокировок, в том числе созданных не при импорте, и ожидания не через
      threading и time самого модуля — queue, select, сокеты, ожидания внутри других модулей (у session_me свой
      threading). Их ловит только страховка проверки (join с пределом).

Сроки проверок с потоками (З19) — одна правда на все: WAIT — признак и завершение (started, wait_until, ручные
сроки, joined), HOLD — держатели подделок (release.wait, Barrier): дольше WAIT, чтобы первой отказала проверка,
а не сценарий. joined(test, threads) — дождаться потоков одним сроком на всех; живые — громкий провал test.
"""
import threading
import time

WAIT = 30.0  # секунд на признак и на завершение потоков: сторож провала, на зелёном прогоне он не ждёт
HOLD = 40.0  # секунд держит подделка (release.wait, Barrier): дольше WAIT — сценарий держится, пока проверка ждёт


def joined(test, threads, limit=WAIT):
    """Дождаться потоков threads — один срок limit на всех, а не на каждый; живые после него — провал проверки test:
    иначе они допишут в следующую проверку."""
    until = time.monotonic() + limit
    for thread in threads:
        thread.join(max(0.0, until - time.monotonic()))
    alive = [thread.name for thread in threads if thread.is_alive()]
    if alive:
        test.fail(f"threads still running {limit} s after release: {alive}")


class Waits:
    """threading и time модуля по контракту выше; asked — записанные ожидания (имя потока, срок)."""

    def __init__(self):
        self.asked = []
        self.threading, self.time = _Threading(self.asked), _Time(self.asked)


class _Threading:
    """threading для модуля: Event() и Condition() с записью wait, остальное — настоящий threading."""

    def __init__(self, asked):
        self._asked = asked

    def __getattr__(self, name):
        return getattr(threading, name)

    def _recorded(self, waiter):
        wait = waiter.wait
        waiter.wait = lambda timeout=None: (self._asked.append((threading.current_thread().name, timeout)),
                                            wait(timeout))[1]
        return waiter

    def Event(self):
        return self._recorded(threading.Event())

    def Condition(self, lock=None):
        return self._recorded(threading.Condition(lock))


class _Time:
    """time для модуля: sleep с записью, остальное — настоящий time."""

    def __init__(self, asked):
        self._asked = asked

    def __getattr__(self, name):
        return getattr(time, name)

    def sleep(self, seconds):
        self._asked.append((threading.current_thread().name, seconds))
        time.sleep(seconds)
