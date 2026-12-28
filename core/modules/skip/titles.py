"""
Пропуск опенинга, фоновая задача: список видео тайтла у источника и записи группы в нём.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Список — у oldyummy, как у кругов новых серий (core/functions/new_episodes_source.py): названия из карточки Shikimori,
поиск по ним, тайтл с тем же номером MAL, все его видео через общий список серий (core/functions/episode_lists.py) —
напрямую, а если так источник недоступен, через мост. Тайтлов с одним номером MAL у источника несколько (части,
которые страница склеивает) — тайтл не берётся: номер серии на странице там не номер записи. Группа в списке — вид
плеера записи и имя озвучки, как его видит страница (source_filters.norm_dub_name); выключенные и снятые плееры не в
счёт.
"""
from __future__ import annotations

from collections.abc import Iterator
from typing import Any

from core.functions import episode_lists, new_episodes_source, skip_store, source_episodes, source_filters
from core.functions import source_routing as routing
from core.functions.skip_store import Group
from core.modules.skip import net

TIMEOUT = 24.0  # поиск и список видео вместе, напрямую и через мост

_ids: dict[int, Any] = {}  # номер MAL → id тайтла у oldyummy: поиск — один раз за жизнь процесса


async def listing(mal_id: int) -> list[dict]:
    """Все видео тайтла. Нет карточки — net.Failed; тайтла нет или их несколько — net.Missing; ни один маршрут не
    помог — routing.RoutesFailed; ответ не 200 — httpx.HTTPStatusError."""
    card, _ = await new_episodes_source.card(mal_id)
    if card is None:
        raise net.Failed("no title card")

    async def run(route: str) -> list[dict]:
        """Поиск (пока id у источника не знаем) и все видео тайтла по маршруту route."""
        client = routing.native("oldyummy", route)
        anime_id = _ids.get(mal_id)
        for name in card.names if anime_id is None else ():
            hits = {item["id"] for item in await client.search(name)
                    if isinstance(item, dict) and item.get("id") and _same(item.get("mal_id"), mal_id)}
            if len(hits) > 1:
                raise net.Missing("several source titles for one MAL id")
            if hits:
                anime_id = _ids[mal_id] = hits.pop()
                break
        if anime_id is None:
            raise net.Missing("no such title at the source")
        return await episode_lists.shared("oldyummy", anime_id, lambda: client.videos(anime_id))

    return await routing.routed("oldyummy", "skip", run, TIMEOUT)


def _same(value: Any, mal_id: int) -> bool:
    """Номер MAL записи поиска совпал с номером тайтла."""
    try:
        return int(value) == mal_id
    except (TypeError, ValueError):
        return False


def _entries(videos: list, mal_id: int) -> Iterator[tuple[Group, int, str]]:
    """Записи списка, которые страница откроет: (группа, номер серии, адрес кадра как в списке)."""
    for video in videos:
        if not isinstance(video, dict):
            continue
        url = str(video.get("iframe_url") or "")
        full = "https:" + url if url.startswith("//") else url
        data = video.get("data") if isinstance(video.get("data"), dict) else {}
        number = source_episodes.episode_number(video.get("number"))
        group = skip_store.group_of(mal_id, full, data.get("dubbing") or data.get("player") or "—")
        if group and number and number > 0 and not source_filters.unplayable_player_url(full):
            yield group, number, url


def record(videos: list, group: Group, episode: int) -> str | None:
    """Адрес кадра серии группы; нет такой записи — None."""
    return next((url for found, n, url in _entries(videos, group.mal_id) if found == group and n == episode), None)


def firsts(videos: list, mal_id: int) -> dict[tuple[str, str], int]:
    """Номер первой серии каждой группы тайтла: (вид, озвучка) → номер."""
    out: dict[tuple[str, str], int] = {}
    for group, n, _ in _entries(videos, mal_id):
        out[(group.kind, group.dub)] = min(out.get((group.kind, group.dub), n), n)
    return out
