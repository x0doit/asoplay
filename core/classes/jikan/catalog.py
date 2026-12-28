"""
Встроенный каталог MAL: парсер Jikan у себя — без публичного API Jikan, запасного каталога и PHP-веб-сервера.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запрос проверяется до PHP и сети (core/classes/jikan/params.py). Страницы MAL — их запрос под общим лимитом MAL,
разбор PHP-парсером, кеш на диске и одна задача на одинаковые запросы — core/classes/jikan/pages.py; здесь ответы
в формате Jikan: карточка, сезон, случайный тайтл, списки с фильтрами и нарезкой на страницы; ready — тот же ответ
только из кеша на диске (разметка HTML-страниц). Скрытые по жалобе правообладателя тайтлы уходят из списков через
фильтр, который регистрирует core.py (register_title_filter): site_settings выше по слоям. Список тайтлов, не
уложившийся в ответ, дособирается в фоне (core/classes/jikan/scans.py).
Имена страниц (TOO_LARGE, forget_title) берут через этот модуль; shutdown здесь гасит и фоновые сборки, и запросы к MAL.
"""
from __future__ import annotations

import asyncio
import json
import logging
import random
import re
from collections.abc import Callable
from typing import Any

from fastapi import HTTPException

from core.classes.jikan import pages, php_bridge, scans
from core.classes.jikan.pages import TOO_LARGE, _native, forget_title  # noqa: F401 — имена каталога
from core.classes.jikan.params import _validate

log = logging.getLogger("asoplay.catalog")
# start_to: не больше START_TO_PAGES страниц MAL на ответ; первые START_TO_EXACT — по дате начала, дальше — end_date
START_TO_PAGES = 5
START_TO_EXACT = 3
_status: dict = {"engine": "jikan", "embedded": True, "ready": False}


def _unregistered(*_args, **_kwargs):
    """Заглушка до регистрации фильтра скрытых тайтлов: без него списки тайтлов не отдаются."""
    raise RuntimeError("Hidden-title filter is not registered: core.py calls "
                       "jikan_catalog.register_title_filter() before serving requests")


# Скрытые по жалобе правообладателя тайтлы решает site_settings: он выше по слоям, и каталог его не импортирует.
# core.py регистрирует его hidden и visible до первого запроса; без регистрации списки тайтлов падают с ясной ошибкой.
_hidden = _unregistered
_visible = _unregistered


def register_title_filter(*, hidden: Callable[[Any], bool], visible: Callable[[list], list]) -> None:
    """Фильтр скрытых тайтлов для списков каталога: hidden(mal_id) — скрыт ли тайтл, visible(items) — список
    без скрытых. Регистрирует core.py до первого запроса."""
    global _hidden, _visible
    _hidden, _visible = hidden, visible


def status() -> dict:
    """Состояние встроенного каталога для /health: готов ли парсер, версии Jikan и PHP."""
    return dict(_status)


async def startup() -> None:
    """Проверить PHP-парсер при старте: готов — версии в состояние, нет — ошибка в журнал, сервер работает дальше."""
    try:
        _status.update(await php_bridge.call({"mode": "health"}), ready=True)
        log.info("Embedded Jikan %s ready (PHP %s)", _status["jikan"], _status["php"])
    except (HTTPException, OSError, asyncio.TimeoutError) as exc:
        _status.update(ready=False)
        log.error("Embedded Jikan unavailable: %s", getattr(exc, "detail", str(exc)))


async def shutdown() -> None:
    """Отменить фоновые сборки списков и запросы к MAL, которые ещё идут, и дождаться их."""
    await scans.shutdown()
    await pages.shutdown()


def _safe(item: dict) -> bool:
    """Тайтл без 18+: рейтинг не Rx и не R+, нет пометки r18 и откровенных жанров."""
    rating = item.get("rating") or item.get("rated") or ""
    return not (rating.startswith(("Rx", "R+")) or item.get("r18") or item.get("explicit_genres"))


def _page(items: list, page: int, limit: int, has_next: bool) -> dict:
    """Страница ответа в формате Jikan: data и pagination."""
    return {"data": items, "pagination": {"current_page": page, "has_next_page": has_next,
            "last_visible_page": page + int(has_next), "items": {"count": len(items), "per_page": limit}}}


async def catalog(path: str, params: dict | None = None) -> dict:
    """Ответ в формате Jikan по пути и фильтрам: карточка, сезон, случайный тайтл или список. Списки фильтруются
    до нарезки на страницы: 18+ (sfw) и скрытые тайтлы."""
    p = _validate(path, params or {})
    page, limit = p.pop("page"), p.pop("limit")
    if path == "random/anime":
        # Random MAL entry from a ranked pool; never assume sequential IDs exist.
        pool = await _native("top/anime", {"page": random.randint(1, 20), "filter": "bypopularity"})
        candidate = random.choice(_visible(pool["data"]) or pool["data"])
        if _hidden(candidate.get("mal_id")):
            raise HTTPException(503, "No suitable random title; retry")
        result = await catalog(f"anime/{candidate['mal_id']}/full")
        if p.get("sfw") == "true" and not _safe(result["data"]):
            raise HTTPException(503, "No suitable random title; retry")
        return result
    if path == "genres/anime" or re.fullmatch(r"anime/\d+(?:/(?:full|characters|recommendations))?", path):
        if re.fullmatch(r"anime/\d+", path):
            path += "/full"
        return {"data": (await _native(path, {}))["data"]}
    if path.startswith("seasons/"):
        rows = (await _native(path, {}))["data"]
        kind = p.get("filter") or p.get("type")
        rows = [x for x in rows if not x.get("continuing")
                and (not kind or (x.get("type") or "").lower() == kind)
                and (p.get("sfw") != "true" or _safe(x))
                and not _hidden(x.get("mal_id"))]
        rows.sort(key=lambda x: (-(x.get("members") or 0), x["mal_id"]))
        offset = (page - 1) * limit
        result = _page(rows[offset:offset + limit], page, limit, len(rows) > offset + limit)
        result["pagination"]["last_visible_page"] = max(1, (len(rows) + limit - 1) // limit)
        return result
    # MAL pages contain 50 rows (100 for episodes). Filter BEFORE slicing — SFW, titles hidden in the AnimeSocial panel
    # (episode rows carry the episode number as mal_id, so they stay) and start_to («год выхода ≤ до» по дате начала;
    # в MAL не уходит: его end_date — конец показа) — so adjacent AsoPlay pages neither lose nor repeat titles.
    native_params = {k: v for k, v in p.items() if k not in ("sfw", "start_to")}
    titles, need = path in ("anime", "top/anime"), page * limit

    def keep(x: dict) -> bool:
        """Строка остаётся: без 18+ при sfw, не скрыта из панели, начало не позже start_to — только когда он задан:
        у строк топа MAL дата вида «Apr 2013», строкой она «больше» «9999», и топ без фильтра пустел бы."""
        return ((p.get("sfw") != "true" or _safe(x)) and not (titles and _hidden(x.get("mal_id")))
                and ("start_to" not in p or (x.get("start_date") or "9999")[:10] <= p["start_to"]))
    rows, more = await _scan(path, native_params, keep, need, START_TO_EXACT if "start_to" in p else 0)
    if "start_to" in p and more and len(rows) <= need:  # точный проход упёрся: добор с end_date, без повторов
        bound = min(p["start_to"], p.get("end_date", "9999-12-31"))
        extra, more = await _scan(path, {**native_params, "end_date": bound}, keep, need - len(rows),
                                  START_TO_PAGES - START_TO_EXACT, {x.get("mal_id") for x in rows})
        rows += extra  # добор не видит начавшиеся до верха и кончившиеся позже (или идущие) — «не всё» всегда
        return {**_page(rows[need - limit:need], page, limit, len(rows) > need), "truncated": True}
    return _page(rows[need - limit:need], page, limit, len(rows) > need or more)


async def ready(path: str, params: dict | None = None) -> dict | None:
    """Готовый ответ каталога — как catalog (фильтры, срезы, sfw и скрытые), но страницы MAL только из кеша на диске,
    до 7 дней (pages.CACHE_ONLY), — для разметки HTML-страниц: без сети и без ожидания чужих запросов. Страницы нет в
    кеше или запрос неверен — None."""
    token = pages.CACHE_ONLY.set(True)
    try:
        return await catalog(path, params)
    except (pages.NotCached, HTTPException):
        return None
    finally:
        pages.CACHE_ONLY.reset(token)


async def _scan(path: str, params: dict, keep: Callable[[dict], bool], need: int, pages: int = 0,
                known: set | frozenset = frozenset()) -> tuple[list, bool]:
    """Строки MAL по страницам с первой, прошедшие keep и не из known, — пока их не больше need, страницы не кончились
    (пустая страница MAL — тоже конец: предохранитель от сломанного has_next_page) и (pages > 0) не прочитано pages
    страниц. Второе — у MAL есть ещё."""
    rows, number = [], 1
    while True:
        result = await _native(path, dict(params, page=number))
        rows.extend(x for x in result["data"] if keep(x) and x.get("mal_id") not in known)
        more = result["has_next_page"] and bool(result["data"])
        if len(rows) > need or not more or number == pages:
            return rows, more
        number += 1


async def fetch(path: str, params: dict | None = None, *, timeout: float = 25) -> tuple[bytes, str, int]:
    """Ответ каталога: JSON байтами, тип и код. 404 — {"data":null}; дольше timeout — 504, а у списка тайтлов — 503
    с Retry-After: сборка идёт дальше, повтор её дождётся (core/classes/jikan/scans.py); другие ошибки — как были."""
    titles = path in ("anime", "top/anime")
    try:
        if titles:  # ключ сборки — путь и все проверенные параметры: родные, sfw, start_to, page и limit
            key = json.dumps([path, _validate(path, params or {})], sort_keys=True)
            data = await scans.answer(key, lambda: catalog(path, params), timeout)
        else:
            data = await asyncio.wait_for(catalog(path, params), timeout)
    except asyncio.TimeoutError as exc:
        if titles:
            raise HTTPException(503, "Catalog page is being prepared", headers={"Retry-After": "10"}) from exc
        raise HTTPException(504, "Embedded catalog request timed out") from exc
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        return b'{"data":null}', "application/json", 404
    return json.dumps(data, ensure_ascii=False).encode(), "application/json", 200


async def search_titles(q: str, limit: int = 10) -> list[dict]:
    """Поиск по каталогу без фильтров сайта — для панели Anime Social: там ищут и скрытые тайтлы."""
    p = _validate("anime", {"q": q})
    return (await _native("anime", {"q": p["q"], "page": 1}))["data"][:limit]
