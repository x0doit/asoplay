"""
Журнал входящих запросов (uvicorn.access) без людей: строка запроса убирается целиком, а в пути вместо человека —
заглушка «…».

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

На проде этот журнал идёт в journald (unit asoplay). Метод, начало пути и код ответа остаются: по ним проверка
зрителей перед перезапуском (tools/release/remote_release.sh, «"(GET|POST|PUT) /(player|account/progress|…)»).
uvicorn.error («WebSocket /ws» [accepted], на нём remote_after.sh) не трогается. Человек в пути — по маршрутам
приложения: {handle} (страница и её API), {peer_id} (друзья, «Поделиться»), {user_id} (блок «Аниме» для соцсети);
uvicorn пишет путь через urllib.parse.quote — «@» приходит как %40. Список PEOPLE сверяет с app.routes
core/tests/test_access_log.py: маршрут с человеком без маски — красный. Ставит фильтр core/__main__.py до uvicorn.run:
его dictConfig снимает с логгера обработчики, но не фильтры.
"""
from __future__ import annotations

import logging
import re

PEOPLE = (
    (re.compile(r"^/(?:@|%40)[^/]+"), "/@…"),                              # /@{handle}, /@{handle}/lists
    (re.compile(r"^/profile/[^/]+"), "/profile/…"),                        # /profile/{handle}/… и страница SPA
    (re.compile(r"^/account/friends/\d+(?=/|$)"), "/account/friends/…"),  # {peer_id}[/accept|/decline]; не title/
    (re.compile(r"^/account/messages/\d+(?=/|$)"), "/account/messages/…"),
    (re.compile(r"^/api/social/lists/\d+(?=/|$)"), "/api/social/lists/…"),
)


def masked(path: str) -> str:
    """Путь из строки журнала без строки запроса и без людей."""
    path = path.split("?", 1)[0]
    for pattern, stub in PEOPLE:
        path = pattern.sub(stub, path, count=1)
    return path


class HidePeople(logging.Filter):
    """Фильтр логгера uvicorn.access: третий из пяти аргументов строки (client, method, path, version, status) —
    путь, его и чистит; запись другого вида пропускает как есть."""

    def filter(self, record: logging.LogRecord) -> bool:
        """Почистить путь в аргументах записи; запись идёт дальше всегда."""
        args = record.args
        if isinstance(args, tuple) and len(args) == 5 and isinstance(args[2], str):
            record.args = args[:2] + (masked(args[2]),) + args[3:]
        return True


def hide_people() -> None:
    """Поставить фильтр на logging.getLogger("uvicorn.access") — один раз."""
    logger = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, HidePeople) for f in logger.filters):
        logger.addFilter(HidePeople())
