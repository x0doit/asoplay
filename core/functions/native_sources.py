"""
Свой источник — old.yummyani.me (oldyummy): поиск, серии, озвучки и видео в том же виде, что у anicli-api.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Клиент — core/classes/sources/oldyummy.py; маршрут (напрямую или через мост VPN) — core/functions/source_routing.py,
ключи найденного — core/functions/sources.py. Маршруты /src/… (core/api/sections/sources) зовут эти функции для
своего источника и дальше работают с ключами так же, как у источников anicli-api. Список видео тайтла для серий —
общий на всех, кто открыл тайтл (core/functions/episode_lists.py).
"""
from __future__ import annotations

from fastapi import HTTPException

from core.classes.sources.oldyummy import OldYummy
from core.functions import source_filters, source_routing as routing, sources
from core.functions.player_hosts import player_kind


async def native_search(source: str, q: str, mal_id: int | None = None, route: str = "direct"):
    """Поиск у своего источника — результаты в виде /src/search с ключами; у oldyummy совпавшие по mal_id —
    вперёд."""
    if source == "oldyummy":
        oy: OldYummy = routing.native("oldyummy", route)
        results = await oy.search(q, limit=20)
        if mal_id:
            exact = [r for r in results if r.get("mal_id") == mal_id]
            if exact:
                results = exact + [r for r in results if r not in exact]
        out = []
        for item in results:
            k = sources.put({
                "type": "anime", "source": "oldyummy",
                "anime_id": item["id"], "title": item["title"],
                "mal_id": item.get("mal_id"),
            })
            out.append({
                "title": item["title"],
                "title_en": item.get("title_en"),
                "thumbnail": item.get("thumbnail"),
                "url": f"https://old.yummyani.me/catalog/item/{item.get('alias','')}",
                "key": k, "source": "oldyummy",
                "year": item.get("year"),
                "mal_id": item.get("mal_id"),
            })
        return out

    raise HTTPException(400, f"unknown native source {source}")


def title_id(source: str, key: str):
    """Id тайтла у своего источника по ключу результата поиска (просроченный ключ — 410 из sources.get); ключ не
    этого источника — 400 bad episode source."""
    obj = sources.get(key)
    if source == "oldyummy" and obj.get("source") == "oldyummy":
        return obj["anime_id"]
    raise HTTPException(400, "bad episode source")


async def episode_videos(source: str, anime_id, route: str = "direct") -> list[dict]:
    """Все видео тайтла у своего источника по маршруту route: у oldyummy — все серии со всеми озвучками сразу."""
    oy: OldYummy = routing.native(source, route)
    return await oy.videos(anime_id)


def numbered(raw: list[dict]) -> list[tuple[int, list[dict]]]:
    """Номера серий по возрастанию с их видео из списка видео тайтла. Номер, у которого ни одно видео не сыграть
    (source_filters.unplayable_player_url), — не в списке; панель действует сразу: общий список хранится сырым."""
    by_num: dict[int, list[dict]] = {}
    for v in raw:
        try:
            num = int(str(v.get("number") or "0").strip() or 0)
        except (TypeError, ValueError):
            num = 0
        if not num:
            continue
        by_num.setdefault(num, []).append(v)
    return [(num, by_num[num]) for num in sorted(by_num)
            if not all(source_filters.unplayable_player_url(v.get("iframe_url") or "") for v in by_num[num])]


def episode(source: str, dubs: list[dict]) -> dict:
    """Серия своего источника с её видео — то, что лежит под ключом серии."""
    return {"type": "episode", "source": source, "dubs": dubs}


def episodes_from(source: str, raw: list[dict]) -> list[dict]:
    """Серии по номерам (numbered) из списка видео тайтла (общего, core/functions/episode_lists.py): у каждой —
    свой ключ на этот вызов с её видео."""
    return [{"num": num, "title": None, "key": sources.put(episode(source, dubs)), "preview": None}
            for num, dubs in numbered(raw)]


async def native_dubs(source: str, key: str, first_playable=None):
    """Озвучки серии oldyummy: одна на имя и вид, с лучшим плеером из тех, что сыграют серию (first_playable —
    source_filters.choose_players), VK — последними; у других — пусто. За ключом озвучки с кадром CVH — её следующие
    плееры (sources.link_next)."""
    obj = sources.get(key)
    if source == "oldyummy" and obj.get("source") == "oldyummy":
        groups: dict[tuple[str, str], list[tuple[str, str]]] = {}
        for v in obj.get("dubs", []):
            d = v.get("data") or {}
            name = (d.get("dubbing") or d.get("player") or "—").strip()
            norm = source_filters.norm_dub_name(name)
            if not norm:
                continue
            iframe_url = v.get("iframe_url") or ""
            if source_filters.unplayable_player_url(iframe_url):
                continue
            kind = "sub" if "субтитры" in name.lower() else "voice"
            groups.setdefault((norm, kind), []).append((iframe_url, name))

        def dub(iframe_url: str, name: str) -> dict:
            """Озвучка oldyummy с плеером iframe_url — то, что лежит под её ключом."""
            return {"type": "dub", "source": "oldyummy", "iframe_url": iframe_url, "name": name}

        chosen = await source_filters.choose_players(groups, first_playable)
        out = []
        for (norm, kind), _score, (iframe_url, name), later in chosen:
            dk = sources.put(dub(iframe_url, name))
            if player_kind(iframe_url) == "cvh":
                sources.link_next(dk, [dub(*other) for other in later])
            out.append({"name": name, "norm": norm, "kind": kind, "key": dk})
        return out
    return []


async def native_videos(source: str, key: str):
    """Видео oldyummy по ключу озвучки — фрейм её плеера."""
    obj = sources.get(key)

    if source == "oldyummy" and obj.get("source") == "oldyummy":
        iframe = obj.get("iframe_url") or ""
        if iframe.startswith("//"):
            iframe = "https:" + iframe
        return [{
            "url": iframe, "quality": None, "type": "iframe",
            "headers": {}, "source_name": obj.get("name", "OldYummy"),
        }]

    raise HTTPException(400, "bad video source")
