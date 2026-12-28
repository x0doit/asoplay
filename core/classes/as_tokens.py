"""
Токены сессий соцсети у сессий AsoPlay: строка aviev_as_sessions — запись, обновление, чтение, удаление.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Токены лежат зашифрованными (core/classes/token_box.py), шифротекст привязан к сессии AsoPlay и полю. Строка, которую
не расшифровать (сменился AV_TOKEN_KEY), — не «связи нет»: state отвечает locked, и сессию из-за этого не закрывают.
Обновление токенов, выход и связь — core/classes/as_sessions.py.
"""
from __future__ import annotations

import time
from typing import Any

from core.classes import db, token_box
from core.classes.clock import utc_now


def _context(session: str, field: str) -> str:
    """Привязка шифротекста к строке и полю: сессия AsoPlay и access или refresh."""
    return f"aviev_as_sessions:{session}:{field}"


def _expiry(tokens: dict[str, Any], field: str, lifetime: int) -> int:
    """Срок из ответа соцсети (Unix), а без него — сейчас + lifetime секунд."""
    try:
        return int(tokens.get(field) or 0) or int(time.time()) + lifetime
    except (TypeError, ValueError):
        return int(time.time()) + lifetime


def _sealed(session: str, tokens: dict[str, Any]) -> tuple[bytes, int, bytes, int]:
    """Токены сессии соцсети зашифрованными, со сроками: (access, срок, refresh, срок)."""
    return (token_box.seal(str(tokens["access_token"]), _context(session, "access")),
            _expiry(tokens, "access_expires_at", int(tokens.get("expires_in") or 3600)),
            token_box.seal(str(tokens["refresh_token"]), _context(session, "refresh")),
            _expiry(tokens, "refresh_expires_at", 90 * 86400))


def insert(session: str, uid: int, tokens: dict[str, Any]) -> None:
    """Связать сессию AsoPlay с новой сессией соцсети; токены — зашифрованными."""
    access, access_exp, refresh, refresh_exp = _sealed(session, tokens)
    now = utc_now()
    with db.connect() as conn:
        cur = conn.cursor()
        cur.execute(
            """INSERT INTO `aviev_as_sessions`
                (`session_token`, `user_id`, `as_session_id`, `access_token`, `access_expires_at`,
                 `refresh_token`, `refresh_expires_at`, `created_at`, `updated_at`)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (session, uid, tokens.get("session_id"), access, access_exp, refresh, refresh_exp, now, now),
        )
        conn.commit()


def update(session: str, tokens: dict[str, Any]) -> None:
    """Записать обновлённые токены сессии соцсети."""
    access, access_exp, refresh, refresh_exp = _sealed(session, tokens)
    with db.connect() as conn:
        cur = conn.cursor()
        cur.execute(
            """UPDATE `aviev_as_sessions` SET `access_token` = %s, `access_expires_at` = %s,
                `refresh_token` = %s, `refresh_expires_at` = %s, `updated_at` = %s
                WHERE `session_token` = %s""",
            (access, access_exp, refresh, refresh_exp, utc_now(), session),
        )
        conn.commit()


def load(session: str) -> dict[str, Any] | None:
    """Токены связи — расшифрованные, со сроком токена доступа; связи нет — None. Не расшифровываются (сменился
    AV_TOKEN_KEY) — access и refresh None."""
    with db.connect() as conn:
        cur = conn.cursor()
        cur.execute(
            """SELECT `access_token`, `access_expires_at`, `refresh_token` FROM `aviev_as_sessions`
                WHERE `session_token` = %s LIMIT 1""",
            (session,),
        )
        row = cur.fetchone()
    if not row:
        return None
    return {"access": token_box.unseal(row[0], _context(session, "access")), "access_expires_at": int(row[1]),
            "refresh": token_box.unseal(row[2], _context(session, "refresh"))}


def state(session: str) -> str:
    """Связь сессии с соцсетью: ok — есть и читается; none — её нет; locked — есть, но не расшифровывается."""
    row = load(session)
    if row is None:
        return "none"
    return "ok" if row["access"] is not None and row["refresh"] is not None else "locked"


def delete(session: str) -> None:
    """Удалить связь сессии AsoPlay с сессией соцсети."""
    with db.connect() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM `aviev_as_sessions` WHERE `session_token` = %s", (session,))
        conn.commit()
