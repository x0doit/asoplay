"""
Стирание тех, кого Anime Social удалила насовсем (core/functions/erasure_rules.py, erasures.py; clients.md §18):
решения по таблицам; проход — запрос за запросом с параметрами, COMMIT и ROLLBACK. На человека — одна транзакция с
курсором, по порядку id и только когда соцсеть отдаёт заглушку стёртого (одна сверка GET /users?ids= на страницу);
сбой базы — откат и стоп на последнем успехе; испорченная запись, человек, которого соцсеть ещё отдаёт или не назвала,
её молчание, полная страница без новых записей и остановка — стоп без сдвига курсора; полный проход — с нуля и без
курсора; живые вкладки — закрыть после commit и стереть ещё раз; жалобы без автора — кадр панели; в журнале
(корневом) — числа и id записей стирания, не люди. Без сети и базы.
Когда идут проходы — test_erasure_schedule.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Вход раздела: части — в core/tests/erasures/, собираются в порядке PARTS.
"""
import unittest

from core.tests.erasures import live, passes

PARTS = (passes, live)


def load_tests(loader, tests, pattern):
    """Проверки частей — в порядке PARTS."""
    return unittest.TestSuite(loader.loadTestsFromModule(part) for part in PARTS)


if __name__ == "__main__":
    unittest.main()
