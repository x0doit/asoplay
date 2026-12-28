"""
Запуск AsoPlay: python -m core из корня проекта.

Автор: Чепела Даниэль Максимович.

Процесс python -m core — родитель (core/classes/supervisor.py): держит адрес и порт (core/config/bind.py: AV_BIND_HOST
и AV_BIND_PORT, по умолчанию 127.0.0.1:8787) и по SIGHUP меняет процесс приложения без простоя. Приложение — в
ребёнке (core/worker.py): uvicorn, журнал входящих запросов без людей и строк запроса (core/classes/access_log.py),
обрыв источника посреди видео без ERROR (core/modules/player/breaks.py), долгие полные сборки мусора — строкой
WARNING (core/classes/gc_watch.py). Здесь приложение не импортируется: этот модуль заново читает и ребёнок (spawn).
"""
import sys

from core import worker
from core.classes import supervisor


def main() -> None:
    """Родитель: сокет, ребёнок, замена по SIGHUP; код выхода — systemd."""
    sys.exit(supervisor.Supervisor(worker.run).serve())


if __name__ == "__main__":
    main()
