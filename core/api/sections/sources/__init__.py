"""
Поиск и просмотр у источников (/src/…) — вход раздела-пакета: подключает части по порядку.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Фронтенд ищет тайтл у источника, затем по ключам — его серии, озвучки серии и видео. Ключи и вызов источника —
core/functions/sources.py, свои источники — core/functions/native_sources.py, фильтры —
core/functions/source_filters.py.

Части — в порядке подключения, он же порядок маршрутов:
    search.py   /src/search, /src/episodes
    media.py    /src/dubs, /src/videos
    names.py    /src/dub-names
Заявленный краулер на любом из них — 403 до обработчика (core/functions/crawlers.py), и на новых частях тоже.
probes.py — пробы самопроверки источников (П18), без маршрутов: их зовёт core.py, сюда она не подключается.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends

from core.api.sections.sources import media, names, search
from core.functions import crawlers

router = APIRouter(dependencies=[Depends(crawlers.refuse)])
for _part in (search, media, names):  # порядок — как до деления, новые части — в конце
    router.include_router(_part.router)
