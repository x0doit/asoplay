"""
Списки тайтлов: статусы, избранное и правила, которые ставят статус сами.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Одна таблица `aviev_user_lists` держит и основной статус (watching / planned /
completed / dropped / postponed), и отдельный флаг is_favorite. Каждая
запись помечена `status_source` = manual | auto — manual побеждает auto.

Автоматические правила:
    - на 10-й минуте просмотра тайтл попадает в watching (auto); dropped (auto) от правила 30 дней — тоже, но только
      по сигналу самого события: позиция от 10 минут или досмотр серии; ручной dropped остаётся,
    - на последней серии по каталогу сервера — в completed (auto),
    - через 30 дней простоя watching → dropped (auto).
Все три правила подчиняются настройке `auto_add_lists` в aviev_account_settings; тайтл, который человек сам убрал
из списков (статус пуст, источник manual), они не возвращают. Первое считает раздел /account/lists/progress-event
(core/api/sections/lists), второе — auto_complete ниже: его зовут и этот раздел, и проверка досмотра после записи
страницы тайтла (core/functions/title_completion.py); третье — sweep_dropped_after_30_days в
core/functions/lists_dropped.py, по расписанию его запускает core/functions/lists_sweep.py.

Действия человека пишутся в активность (core.functions.activity) там, где он их делает; досмотр — со временем
досмотра. Автоперенос через 30 дней в активность не пишется: график профиля — о том, что человек делал сам; в списке
перенос виден по status_source='auto'.

Публичный профиль (раздел /profile/… и страница /@handle) берёт счётчики и записи человека из
core/functions/lists_public.py (counts_for и items_for), список статусов — отсюда (STATUSES).

Любое изменение статусов — здесь (upsert_status, remove_entry) и в правиле 30 дней (lists_dropped.py) — и «Скрыть мои
списки» зовут одну точку changed(): блок «Аниме» в профиле соцсети узнаёт, что пора перечитать списки
(core/functions/lists_signal.py).
"""
from __future__ import annotations

from datetime import datetime
from typing import Any

from core.classes.clock import utc_now
from core.classes.jikan import catalog as jikan_catalog
from core.functions import lists_signal
from core.functions.activity import record_event

STATUSES = ("watching", "planned", "completed", "dropped", "postponed")


async def mal_id_exists(mal_id: int) -> bool:
    """Проверяет, существует ли запись в MyAnimeList. Подтягивает Jikan,
    кэш у нас уже стоит (1 ч per-id), так что проверка практически бесплатная.

    Возвращает True при HTTP 200, False при 404, True при 5xx — потому что
    временная недоступность Jikan не повод блокировать пользователя. Это
    «сильная валидация для откровенных мертвецов, мягкая для флейковой сети».
    """
    try:
        _, _, status = await jikan_catalog.fetch(f"anime/{mal_id}", timeout=6)
    except Exception:
        return True
    if status == 404:
        return False
    return True


# ---------- helpers ----------
def row_to_public(row: tuple) -> dict[str, Any]:
    """Строка aviev_user_lists — в запись списка для ответа."""
    (user_id, mal_id, status, source, is_fav, title, poster, added_at, updated_at) = row
    return {
        "mal_id": int(mal_id),
        "status": status,
        "status_source": source,
        "is_favorite": bool(is_fav),
        "title": title or "",
        "poster_url": poster or "",
        "added_at": added_at.isoformat() if added_at else None,
        "updated_at": updated_at.isoformat() if updated_at else None,
    }


def auto_add_enabled(conn, user_id: int) -> bool:
    """Включены ли у человека автоматические правила списков (по умолчанию — да)."""
    cur = conn.cursor()
    cur.execute(
        "SELECT auto_add_lists FROM aviev_account_settings WHERE user_id=%s",
        (user_id,),
    )
    row = cur.fetchone()
    if not row:
        return True  # default ON
    return bool(row[0])


def fetch_entry(conn, user_id: int, mal_id: int) -> dict[str, Any] | None:
    """Запись тайтла в списках человека или None."""
    cur = conn.cursor()
    cur.execute(
        """SELECT user_id, mal_id, status, status_source, is_favorite,
                  title, poster_url, added_at, updated_at
            FROM aviev_user_lists WHERE user_id=%s AND mal_id=%s""",
        (user_id, mal_id),
    )
    row = cur.fetchone()
    return row_to_public(row) if row else None


def upsert_status(conn, user_id: int, mal_id: int, status: str | None,
                  source: str, title: str = "", poster_url: str = "") -> None:
    """Поставить статус тайтла (manual или auto); избранное не трогается."""
    now = utc_now()
    cur = conn.cursor()
    cur.execute(
        """INSERT INTO aviev_user_lists
            (user_id, mal_id, status, status_source, is_favorite,
             title, poster_url, added_at, updated_at)
            VALUES (%s, %s, %s, %s, 0, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
                status=VALUES(status),
                status_source=VALUES(status_source),
                title=IF(VALUES(title)<>'', VALUES(title), title),
                poster_url=IF(VALUES(poster_url)<>'', VALUES(poster_url), poster_url),
                updated_at=VALUES(updated_at)""",
        (user_id, mal_id, status, source, title, poster_url, now, now),
    )
    changed(user_id)


def remove_entry(conn, user_id: int, mal_id: int) -> None:
    """Убрать тайтл из списков человека совсем — и статус, и избранное."""
    conn.cursor().execute("DELETE FROM aviev_user_lists WHERE user_id=%s AND mal_id=%s", (user_id, mal_id))
    changed(user_id)


def changed(user_id: int) -> None:
    """Списки человека или «Скрыть мои списки» изменились: сигнал соцсети. Сигнал идёт с задержкой и после commit
    вызывающего; лишний (откат) безвреден — соцсеть просто перечитает тот же ответ."""
    lists_signal.changed(user_id)


def auto_complete(conn, user_id: int, mal_id: int, *, at: datetime | None = None, title: str = "",
                  poster_url: str = "") -> dict[str, Any] | None:
    """Последняя серия по каталогу досмотрена: completed (auto) и complete в активность (at — время досмотра).
    Только при включённых авто-списках и статусе пусто, «Смотрю» или «в планах»; запирают ручная очистка и ручные
    «Просмотрено», «Брошено», «Отложено». Новая запись списка — или None, если статус не менялся."""
    if not auto_add_enabled(conn, user_id):
        return None
    entry = fetch_entry(conn, user_id, mal_id)
    status = entry.get("status") if entry else None
    if status not in (None, "watching", "planned") or (status is None and entry and entry["status_source"] == "manual"):
        return None
    upsert_status(conn, user_id, mal_id, status="completed", source="auto", title=title, poster_url=poster_url)
    record_event(conn, user_id, kind="complete", mal_id=mal_id, meta="auto", at=at)
    return fetch_entry(conn, user_id, mal_id)
