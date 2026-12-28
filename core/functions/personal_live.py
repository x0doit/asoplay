"""
Кадр «personal» своим вкладкам: своя оценка тайтла, озвучка, выбранная на тайтле, и прогресс с «Продолжить просмотр» —
сразу во всех вкладках человека, и в той, что сменила. Путь — как у настроек (core/api/sections/account/settings.py):
после commit → realtime.personal_changed → Hub._to_people([uid]); друзьям и в присутствие — никогда. В кадре одна
часть: what (rating | dub | watch | watch_cleared), её полные значения после записи и activity — вставлена или стёрта
этим запись дневника. Часть watch — {mal_id, history}: строка тайтла как в GET /account/history
(core/functions/watch_feed.py) или None; серий в ней нет — открытая страница тайтла перечитывает их сама.

Перемены списков идут прежним кадром «lists» — lists(): от тех же записей (авто-правила прогресса, «не смотрел») и
ручные — статус, избранное, удаление (core/api/sections/lists/entries.py); у ручных в кадре и activity.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
from __future__ import annotations

from typing import Any


def tell(user_id: int, what: str, *, activity: bool = False, **values: Any) -> None:
    """Из обычного обработчика (поток), после commit: кадр {"type": "personal", "what": what, …values, "activity": …}
    во все вкладки человека user_id."""
    from core.functions import realtime  # модуль хаба — при вызове, как в account/settings.py
    realtime.personal_changed(int(user_id), {"what": what, **values, "activity": bool(activity)})


def lists(user_id: int, mal_id: int, entry: dict[str, Any] | None, *, activity: bool | None = None) -> None:
    """Из обработчика, после commit: запись тайтла в списках сменилась — прежний кадр «lists» с ней во все вкладки
    человека. Записи больше нет («не смотрел» снял статус, который ставил сам; тайтл убрали из списков) — {mal_id,
    status: None, is_favorite: False}: так её понимают и store (js/account/events.js), и открытые «Списки».
    activity (ручные смены) — вставила ли смена запись в дневник; у перемен от прогресса её несёт кадр watch."""
    from core.functions import realtime
    gone = {"mal_id": int(mal_id), "status": None, "status_source": None, "is_favorite": False}
    extra = {} if activity is None else {"activity": bool(activity)}
    realtime.lists_changed(int(user_id), [entry or gone], **extra)
