"""
Сторож ответов (tools/guard/responses.py): временный пользователь — его аккаунт на прогон и вопросы от его имени.

Автор: Чепела Даниэль Максимович.

У временного аккаунта (core/tests/temp_account.py) нет связи с соцсетью, и живой сервер закрывает его сессию на первом
же вопросе «кто вошёл» (core/functions/session_me.py: Gone) — все его /account/* были бы 401. Поэтому его вопросы
задаются приложению core/core.py здесь же, через TestClient без запуска (lifespan не идёт: ни фоновых задач, ни VPN),
как в sql_trace.py. Подменено одно — «кто вошёл»: core.auth.current_user_optional по cookie сессии временного аккаунта
отдаёт его человека (строки сессии и аккаунта в базе, как дал бы вход), без неё — гостя; current_user_required стоит
на нём, и 401 остаётся настоящим кодом. Обработчики и база — настоящие; подмена живёт только здесь и снимается после
прогона. /auth/me (LIVE_USER) спрашивает «кто вошёл» не зависимостью, а напрямую — ему отвечает живой сервер.
.env грузится при импорте модуля, как первой строкой core.py: часть настроек приложения читает окружение при своём
импорте, а responses.py импортирует этот модуль раньше кода приложения.
"""
from __future__ import annotations

from contextlib import contextmanager
from typing import Any, Callable, Iterator

import httpx
from fastapi import Cookie
from fastapi.testclient import TestClient

from core.config import env

env.load()  # до остальных импортов приложения, как в core.py
from core.auth import current_user_optional  # noqa: E402
from core.classes import accounts  # noqa: E402
from core.classes.db import connect  # noqa: E402
from core.functions import sessions  # noqa: E402
from core.tests.temp_account import TempAccount  # noqa: E402
from responses_cases import LIVE_USER, _SEED  # noqa: E402


def _person(token: str) -> dict[str, Any]:
    """Человек сессии временного аккаунта, как его дал бы вход: строки сессии и аккаунта в базе (id выдан базой)."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("SELECT a.user_id, a.alias, a.name, a.lastname, a.email FROM aviev_sessions s "
                    "JOIN Just_accounts a ON a.user_id = s.user_id WHERE s.token = %s", (token,))
        uid, alias, first, last, email = cur.fetchone()
    return accounts.person({"id": int(uid), "alias": alias, "first_name": first, "last_name": last, "email": email},
                           email=True)


@contextmanager
def temp_user(live: httpx.Client) -> Iterator[Callable[[str], httpx.Response]]:
    """Временный аккаунт с данными _SEED на прогон и вопрос от его имени: путь из LIVE_USER — живому серверу, прочие —
    приложению сторожа. Выход — аккаунт и всё его удалены, подмена снята."""
    from core.core import app  # здесь: сборка приложения — только когда идёт прогон, после тишины журнала в run()
    with TempAccount(_SEED) as token:
        me = _person(token)

        def who(session: str | None = Cookie(default=None, alias=sessions.COOKIE_NAME)) -> dict[str, Any] | None:
            """Подмена core.auth.current_user_optional: вошёл только тот, чья это сессия, — временный аккаунт."""
            return me if session == token else None

        app.dependency_overrides[current_user_optional] = who
        inside = TestClient(app, base_url=str(live.base_url), raise_server_exceptions=False, follow_redirects=False,
                            cookies={sessions.COOKIE_NAME: token}, client=("127.0.0.1", 50000))
        try:
            yield lambda path: (live.get(path, cookies={sessions.COOKIE_NAME: token}) if path in LIVE_USER
                                else inside.get(path))
        finally:
            app.dependency_overrides.pop(current_user_optional, None)
