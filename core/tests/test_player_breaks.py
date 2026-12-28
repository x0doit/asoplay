"""
Обрыв источника посреди видео: строка INFO без трассы вместо ERROR uvicorn. Фильтр «uvicorn.error» снимает только
UpstreamBodyBroke и группы из них; под настоящим uvicorn без фильтра — ERROR на каждый обрыв потока, с фильтром — ни
одного, и каждый снятый учтён строкой INFO или «N more».

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Вход раздела: части — в core/tests/player_breaks/, собираются в порядке PARTS.
"""
import unittest

from core.tests.player_breaks import e2e, log_filter

PARTS = (log_filter, e2e)


def load_tests(loader, tests, pattern):
    """Проверки частей — в порядке PARTS."""
    return unittest.TestSuite(loader.loadTestsFromModule(part) for part in PARTS)


if __name__ == "__main__":
    unittest.main()
