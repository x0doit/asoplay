"""
Когда идёт стирание (core/functions/erasure_schedule.py): до startup() и после shutdown() поводы ничего не делают —
проверки, которые шлют хабу snapshot_ok, настоящего прохода не откроют, а сервер поднимает расписание раньше realtime;
проход в процессе один, повод во время любого (и суточного) и пока замок освобождается — ещё один по курсору после
него; проход в другом процессе — повтор через RETRY; сбой прохода — в журнал, поток не поднялся — замок свободен;
суточный — полный, через daily_slots, отметка только за дошедший до конца, без соцсети — молча. Сам проход —
test_erasures.py. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Вход раздела: части — в core/tests/erasures/ (start, occasions, daily), собираются в порядке PARTS.
"""
import unittest

from core.tests.erasures import daily, occasions, start

PARTS = (start, occasions, daily)


def load_tests(loader, tests, pattern):
    """Проверки частей — в порядке PARTS."""
    return unittest.TestSuite(loader.loadTestsFromModule(part) for part in PARTS)


if __name__ == "__main__":
    unittest.main()
