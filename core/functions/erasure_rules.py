"""
Что стирать у того, кого Anime Social удалила насовсем (clients.md §18), и как: решения по таблицам и стирание одного
человека в открытой транзакции. Проход — core/functions/erasures.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Решение есть у каждой таблицы aviev_* и у каждого столбца человека в них: ERASE — стереть строки человека,
WITHOUT_AUTHOR — оставить без автора (столбец допускает NULL; слово владельца «СС-44.11. Оставить без автора»),
UNTOUCHED — не трогать: журнал и подписи модераторов, а таблицы без людей — с ключом (таблица, None). Сторож
tools/guard/erasure_tables.py сверяет решения с миграциями. Сессии для вкладок — только живые: не закрытые и не
истёкшие, как в sessions._owner (закрытых строк у стёртого много, их вкладок давно нет).
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from core.config import config

ERASE = {
    ("aviev_user_lists", "user_id"): "списки", ("aviev_title_ratings", "user_id"): "оценки",
    ("aviev_watch_history", "user_id"): "история", ("aviev_episode_progress", "user_id"): "прогресс",
    ("aviev_favorites", "user_id"): "избранное", ("aviev_dub_prefs", "user_id"): "озвучки",
    ("aviev_account_settings", "user_id"): "настройки", ("aviev_privacy", "user_id"): "приватность",
    ("aviev_activity", "user_id"): "активность", ("aviev_import_marks", "user_id"): "импорт",
    ("aviev_as_events", "user_id"): "очередь событий", ("aviev_as_sessions", "user_id"): "связи с соцсетью",
    ("aviev_sessions", "user_id"): "сессии", ("aviev_skip_fixes", "user_id"): "поправки пропуска",
}
WITHOUT_AUTHOR = {("aviev_reports", "user_id"): "жалобы без автора"}
UNTOUCHED = {
    ("aviev_admin_audit", "user_id"): "журнал модераторов", ("aviev_reports", "updated_by"): "подпись модератора",
    ("aviev_title_flags", "updated_by"): "подпись модератора",
    ("aviev_site_settings", "updated_by"): "подпись модератора",
    ("aviev_dub_names", None): "людей нет: названия озвучек", ("aviev_image_store", None): "людей нет: картинки",
    ("aviev_image_titles", None): "людей нет: картинки тайтлов",
    ("aviev_task_runs", None): "людей нет: отметки фоновых проходов",
    ("aviev_title_pages", None): "людей нет: кеш страниц тайтлов",
    ("aviev_watch_time", None): "людей нет: секунды просмотра по часам",
    ("aviev_cursors", None): "людей нет: курсоры списков соцсети",
    ("aviev_episode_notices", None): "людей нет: о каких сериях уже сказали",
    ("aviev_skip_prints", None): "людей нет: отпечатки звука серий",
    ("aviev_skip_times", None): "людей нет: края опенинга и эндинга серий",
    ("aviev_skip_queue", None): "людей нет: очередь серий на поиск краёв",
    ("aviev_skip_traffic", None): "людей нет: трафик закачки звука",
}


def erase_person(cur: Any, user_id: int, now: datetime) -> tuple[dict[str, int], list[str]]:
    """Стереть человека в открытой транзакции: сколько строк по спискам и токены его живых сессий (выбраны до
    DELETE — их вкладки закроют после commit)."""
    cutoff = now - timedelta(days=config.SESSION_TTL_DAYS)
    cur.execute("SELECT `token` FROM `aviev_sessions` WHERE `user_id` = %s AND `revoked` = 0"
                " AND (`last_seen_at` IS NULL OR `last_seen_at` >= %s)", (user_id, cutoff))
    tokens = [str(row[0]) for row in cur.fetchall()]
    counts: dict[str, int] = {}
    for (table, column), what in ERASE.items():
        cur.execute(f"DELETE FROM `{table}` WHERE `{column}` = %s", (user_id,))
        counts[what] = max(cur.rowcount, 0)
    for (table, column), what in WITHOUT_AUTHOR.items():
        cur.execute(f"UPDATE `{table}` SET `{column}` = NULL WHERE `{column}` = %s", (user_id,))
        counts[what] = max(cur.rowcount, 0)
    return counts, tokens
