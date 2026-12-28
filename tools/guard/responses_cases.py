"""
Сторож ответов (tools/guard/responses.py): что спрашивается и чем засеян временный аккаунт проверки.

Автор: Чепела Даниэль Максимович.

Запросы гостем (GUEST), временным пользователем (USER; живому серверу — только LIVE_USER, прочие — приложению
в процессе сторожа, responses_user.py) и администратором панели (ADMIN; UNSIGNED — без подписи); что в ответах —
состояние процесса, а не кода (PROCESS_STATE), и что меняется само, без нашего кода (DATA); строки AsoPlay
временного аккаунта (_SEED, core/tests/temp_account.py) — с одним и тем же временем. Его берут responses.py и
responses_user.py: responses.py сам кладёт в путь импорта корень проекта и папку tools/guard (встраиваемый Python
OSPanel папку скрипта туда не добавляет), как alias_attrs.py и dead_patches.py для своих частей.
"""
from __future__ import annotations

from datetime import datetime

from core.tests.temp_account import HANDLE

# Состояние процесса, а не кода: после перезапуска сервера (а сверка «до/после» всегда идёт через него) оно другое —
# время сборки списков adblock, счётчики и задержки источников, какие из них остывают. Ключи остаются в сравнении,
# значения — нет. «[]» — каждый элемент списка, путь без листа — всё под ним.
PROCESS_STATE = {
    "guest GET /health": ["adblock.updated_at", "adblock.refreshing", "source_health", "cooling"],
    "guest GET /adblock/status": ["updated_at", "refreshing"],
    "guest GET /source-health": [""],
    # Не процесс, а «сегодня»: окно графика активности (from, to) и его дни сдвигаются каждый день, засеянный день
    # _DAY — по списку дней. Год (?days=365) держит _DAY в окне до 2027-10-19; сравниваются длина окна, итоги (totals:
    # в них засеянные события) и лента. Гость — окно по умолчанию (30 дней): событий в нём нет, нулевые итоги
    # проверяются как есть, а в годовом окне могли бы оказаться давние события
    "user GET /account/activity?days=365": ["from", "to", "days"],
    f"guest GET /profile/{HANDLE}/activity": ["from", "to", "days"],
}
# Данные, которые меняются сами, без нашего кода: каталог MAL и Shikimori через прокси обновляется, когда истекает
# кеш, карта сайта прирастает тайтлами, которые кто-то открыл, журнал панели — каждым действием администратора,
# сводка панели — своими пробами, зрителями и счётчиками. У них сравнивается строение ответа: ключи JSON на всех
# уровнях, а у карты сайта — виды адресов и теги.
DATA = {"guest GET /proxy/jikan/anime/52991", "guest GET /proxy/jikan/anime/1535", "guest GET /shiki/anime/52991",
        "guest GET /shiki/batch?ids=52991,1535", "guest GET /sitemap.xml", "admin GET /api/admin/audit",
        "admin GET /api/admin/summary"}

GUEST = [
    "/health", "/sources", "/source-health", "/adblock/status", "/adblock/check?url=https://doubleclick.net/ad.js",
    "/adblock/check", "/reports/kinds", "/auth/config", "/auth/me", "/auth/as/whoami", "/auth/register",
    "/auth/as/start?next=/", "/account/favorites", "/account/lists", "/account/friends", "/src/search",
    "/src/episodes?key=nope", "/player/frame", "/proxy/img", "/proxy/jikan/anime/52991", "/proxy/jikan/anime/1535",
    "/shiki/anime/52991", "/shiki/batch?ids=52991,1535", "/sitemap.xml", "/robots.txt", "/", "/catalog", "/login",
    "/my/lists", "/top", "/favorites", "/watching", "/history?x=1", "/my/watching", "/my/history",
    "/anime/52991", "/anime/1535-death-note/", "/anime/99999999-nope/", f"/@{HANDLE}",
    "/@nobody-here-at-all", f"/profile/{HANDLE}/summary", f"/profile/{HANDLE}/activity",
    f"/profile/{HANDLE}/activity/recent", f"/profile/{HANDLE}/lists", "/no-such-page-anywhere",
]
USER = [
    "/auth/me", "/auth/as/whoami", "/account/favorites", "/account/history", "/account/ratings", "/account/dub-prefs",
    "/account/settings", "/account/privacy", "/account/lists", "/account/lists?status=watching", "/account/lists/counts",
    "/account/activity?days=365", "/account/activity/recent", "/account/import-marks", "/account/progress/52991",
    "/account/friends", "/account/friends/requests", "/account/friends/suggestions", "/account/friends/title/52991",
]
# «Кто вошёл» у /auth/me решает session_state напрямую, а не зависимость (core/api/sections/auth.py): подменять
# нечего, его спрашивает живой сервер. Остальным USER отвечает приложение сторожа с подменой (responses_user.py)
LIVE_USER = {"/auth/me"}
ADMIN = [
    "/api/admin/summary", "/api/admin/reports?status=open", "/api/admin/reports?status=fixed", "/api/admin/titles",
    "/api/admin/titles?q=1535", "/api/admin/settings", "/api/admin/audit", "/api/admin/no-such-method",
]
UNSIGNED = [("GET", "/api/admin/summary"), ("POST", "/api/admin/summary")]


# Данные AsoPlay временного аккаунта — с одним и тем же временем, чтобы ответы не зависели от дня записи
_T1, _T2, _DAY = datetime(2026, 10, 1, 12, 0), datetime(2026, 10, 20, 18, 30), datetime(2026, 10, 20).date()
_SEED = [
    ("INSERT INTO aviev_user_lists (user_id, mal_id, status, status_source, is_favorite, title, poster_url, added_at, "
     "updated_at) VALUES (%s, %s, %s, %s, %s, %s, '', %s, %s)",
     [(52991, "watching", "auto", 0, "Фрирен", _T1, _T2), (1535, None, "manual", 1, "Тетрадь смерти", _T1, _T1),
      (20, "planned", "manual", 0, "Наруто", _T1, _T1)]),
    ("INSERT INTO aviev_watch_history (user_id, mal_id, last_episode, episode_seconds, episode_duration, episodes_total, "
     "title, poster_url, updated_at) VALUES (%s, %s, %s, %s, %s, %s, %s, '', %s)",
     [(52991, 3, 700, 1440, 28, "Фрирен", _T2)]),
    ("INSERT INTO aviev_episode_progress (user_id, mal_id, episode_num, seconds, duration, updated_at) "
     "VALUES (%s, %s, %s, %s, %s, %s)", [(52991, 1, 1440, 1440, _T2), (52991, 2, 1440, 1440, _T2), (52991, 3, 700, 1440, _T2)]),
    ("INSERT INTO aviev_activity (user_id, day, kind, mal_id, meta, at) VALUES (%s, %s, %s, %s, %s, %s)",
     [(_DAY, "watch_start", 52991, "ep=1", _T2), (_DAY, "list_add", 20, "planned:manual", _T1), (_DAY, "rate", 1535, "", _T1)]),
    ("INSERT INTO aviev_title_ratings (user_id, mal_id, score, set_at) VALUES (%s, %s, %s, %s)", [(1535, 9, _T1)]),
    ("INSERT INTO aviev_dub_prefs (user_id, mal_id, dub_norm, updated_at) VALUES (%s, %s, %s, %s)",
     [(52991, "anilibria", _T1)]),
    ("INSERT INTO aviev_account_settings (user_id, autonext, auto_add_lists, settings_json, updated_at) "
     "VALUES (%s, %s, %s, %s, %s)", [(0, 1, '{"theme": "dark"}', _T1)]),
    ("INSERT INTO aviev_privacy (user_id, hide_lists, hide_activity, hide_presence, show_watching, updated_at) "
     "VALUES (%s, %s, %s, %s, %s, %s)", [(0, 0, 0, 1, _T1)]),
    ("INSERT INTO aviev_import_marks (user_id, kind, imported_at, n_items) VALUES (%s, %s, %s, %s)",
     [("favorites", _T1, 1)]),
]
