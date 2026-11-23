"""
Общая обвязка проверок поиска по-русски (test_catalog_ru*.py): записанные живые выдачи Shikimori, поддельные Shikimori и
yummy вместо кеша запросов, флаги панели по умолчанию. Не раздел проверок (run.py берёт только test_*.py).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import json
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

from core.classes import http_cache
from core.functions import catalog_ru, site_settings

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "shikimori_search.json").read_text(encoding="utf-8"))
OWNER = "Девушки и танки"


def item(mal, aired_on=None, score=None, episodes=None, name="", russian="Девушки и танки"):
    return {"id": mal, "aired_on": aired_on, "score": score, "episodes": episodes, "name": name, "russian": russian}


def yummy_item(mal, kind, year, status="released"):
    return {"remote_ids": {"myanimelist_id": mal}, "title": "Девушки и танки", "type": {"alias": kind}, "year": year,
            "anime_status": {"alias": status}, "rating": {"myanimelist_rating": 7}}


class Shikimori:
    """Поддельные Shikimori и yummy: страницы — по «тексту|season», «тексту#жанр» или тексту, из записанных выдач или
    свои; запросы — в calls. down — Shikimori отвечает 503; paused — кеш запросов бросает 503, как на паузе после 429."""

    def __init__(self, pages=None, popularity=None, down=False, yummy=(), paused=False):
        self.pages, self.popularity, self.down, self.yummy, self.calls = pages or FIXTURE["pages"], popularity, down, yummy, []
        self.paused = paused

    async def __call__(self, method, url, params=None, **kw):
        params = dict(params or {})
        self.calls.append(params)
        if "yummyani" in url:
            return json.dumps({"response": list(self.yummy)}).encode(), "application/json", 200
        if self.paused:
            raise HTTPException(503, "catalog upstream temporarily unavailable")
        if self.down:
            return b"Service Unavailable", "text/plain", 503
        if "ids" in params:
            wanted = set(params["ids"].split(","))
            found = [{"id": i} for i in self.popularity or FIXTURE["popularity"]["order"] if str(i) in wanted]
            return json.dumps(found[(params["page"] - 1) * 50:params["page"] * 50]).encode(), "application/json", 200
        keys = (f"{params['search']}|{params.get('season')}", f"{params['search']}#{params.get('genre')}", params["search"])
        pages = next((self.pages[key] for key in keys if key in self.pages), [])
        page = pages[params["page"] - 1] if params["page"] <= len(pages) else []
        return json.dumps(page).encode(), "application/json", 200


class Base(unittest.IsolatedAsyncioTestCase):
    def use(self, fake):
        self.fake = fake
        for item_ in (patch.object(http_cache, "cached_fetch", new=fake),
                      patch.object(site_settings.state, "flags", site_settings.Flags())):
            item_.start()
            self.addCleanup(item_.stop)

    async def everything(self, q, **filters):
        return (await catalog_ru.search(q, 1, 500, **filters))["data"]


def ids(found):
    return [x["id"] for x in found]
