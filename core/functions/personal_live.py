"""
Кадр «personal» своим вкладкам: своя оценка тайтла и озвучка, выбранная на тайтле, — сразу во всех вкладках человека,
и в той, что сменила. Путь — как у настроек (core/api/sections/account/settings.py): после commit →
realtime.personal_changed → Hub._to_people([uid]); друзьям и в присутствие — никогда. В кадре одна часть: what
(rating | dub), её полные значения после записи и activity — вставлена ли этим запись дневника.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
from __future__ import annotations

from typing import Any


def tell(user_id: int, what: str, *, activity: bool = False, **values: Any) -> None:
    """Из обычного обработчика (поток), после commit: кадр {"type": "personal", "what": what, …values, "activity": …}
    во все вкладки человека user_id."""
    from core.functions import realtime  # модуль хаба — при вызове, как в account/settings.py
    realtime.personal_changed(int(user_id), {"what": what, **values, "activity": bool(activity)})
