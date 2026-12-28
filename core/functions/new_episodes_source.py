"""
Уведомления о новых сериях (core/functions/new_episodes.py), часть: что известно о тайтле снаружи.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Карточка Shikimori говорит, когда ждать: статус (ongoing, released, anons) и выход следующей серии
(next_episode_at), а у вышедшего тайтла — сколько в нём серий (episodes) и день выхода последней (released_on). Её
берёт тот же кешированный запрос, что и русское название страницы тайтла, — не чаще раза в CARD_TTL. Список oldyummy
говорит, что уже есть у AsoPlay: поиск по названиям карточки, тайтл с тем же номером MAL и все его видео — наибольший
целый номер серии среди видео с плеером, который AsoPlay откроет (то же правило, что у озвучек:
source_filters.unplayable_player_url — снятый и выключенный хост и вид, выключенный в панели, не в счёт; дробный вроде
«1168.5» не номер, как везде: source_episodes.episode_number), и сколько видео в списке всего.
yummy_anime берёт те же данные того же каталога, а у oldyummy покрытие не меньше. Источник — напрямую, а если так он
недоступен, через мост (source_routing.routed), мимо счёта сбоев источника и окна зрителей: опрос не решает, что
показывать людям. Прочитанный список видео кладётся в общий список серий (core/functions/episode_lists.py) до кадра
страницам и рассылки: страницы и люди из уведомления получают новую серию без запроса к источнику.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any

from core.classes import http_cache
from core.classes.http_cache import SHIKI_HEADERS, SHIKI_ORIGIN
from core.functions import episode_lists, source_episodes, source_filters, source_routing as routing

log = logging.getLogger("asoplay.new_episodes")

CARD_TTL = 12 * 3600
TIMEOUT = 24.0  # поиск и список видео вместе, напрямую и через мост — как серии у /src/episodes

_ids: dict[int, Any] = {}  # номер MAL → id тайтла у oldyummy: поиск — один раз за жизнь процесса


@dataclass(frozen=True)
class Card:
    """Карточка Shikimori: статус, выход следующей серии (UTC без пояса), названия для поиска у источника, сколько
    серий всего (0 — неизвестно) и день выхода последней (дата без времени и пояса; нет — None)."""
    status: str
    next_at: datetime | None
    names: tuple[str, ...]
    episodes: int = 0
    released_on: date | None = None


@dataclass(frozen=True)
class Found:
    """Список серий у источника: наибольший целый номер среди видео, которые AsoPlay откроет (0 — тайтла там нет
    или открыть нечего), и сколько видео в списке всего (правило большого списка)."""
    episode: int
    videos: int


async def card(mal_id: int) -> tuple[Card | None, bool]:
    """Карточка тайтла и был ли за ней запрос в сеть (свежая в кеше — нет). Нет карточки (404, сбой без кеша, не
    JSON) — None: круг этот тайтл пропустит."""
    url = f"{SHIKI_ORIGIN}/api/animes/{mal_id}"
    went = await http_cache.cache_read(http_cache.cache_key("GET", url), CARD_TTL) is None
    try:
        content, _, status = await http_cache.cached_fetch("GET", url, ttl=CARD_TTL, timeout=10, headers=SHIKI_HEADERS)
        data = json.loads(content) if status == 200 else None
    except Exception as exc:  # noqa: BLE001 — Shikimori не ответил: тайтл ждёт следующего круга
        log.info("new episodes: no Shikimori card for %s (%s)", mal_id, type(exc).__name__)
        return None, went
    if not isinstance(data, dict):
        return None, went
    english = data.get("english") if isinstance(data.get("english"), list) else []
    names = [data.get("name"), *english[:1], data.get("russian")]
    clean = tuple(dict.fromkeys(n.strip() for n in names if isinstance(n, str) and n.strip()))
    return Card(str(data.get("status") or ""), _utc(data.get("next_episode_at")), clean, _count(data.get("episodes")),
                _day(data.get("released_on"))), went


def _count(value: Any) -> int:
    """Число серий карточки; не целое или не больше нуля — 0 (неизвестно)."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def _day(value: Any) -> date | None:
    """День карточки («2026-12-13») — дата без пояса; нет его или не разобрать — None."""
    if not isinstance(value, str):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _utc(value: Any) -> datetime | None:
    """Время карточки («2026-12-27T17:15:00.000+03:00») → UTC без пояса; нет его, без пояса или не разобрать — None."""
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment.astimezone(timezone.utc).replace(tzinfo=None) if moment.tzinfo else None


async def latest(mal_id: int, names: tuple[str, ...]) -> Found:
    """Серии тайтла у oldyummy; тайтла с тем же номером MAL не нашлось — Found(0, 0). Ни один маршрут не помог —
    routing.RoutesFailed, ответ на видео не 200 — httpx.HTTPStatusError: круг спросит позже."""
    async def run(route: str) -> Found:
        """Поиск по названиям (пока id у источника не знаем) и все видео тайтла по маршруту route."""
        client = routing.native("oldyummy", route)
        anime_id = _ids.get(mal_id)
        for name in names if anime_id is None else ():
            hit = next((item for item in await client.search(name) if _same(item.get("mal_id"), mal_id)), None)
            if hit is not None and hit.get("id"):
                anime_id = _ids[mal_id] = hit["id"]
                break
        if anime_id is None:
            return Found(0, 0)
        started = episode_lists.now()
        videos = await client.videos(anime_id)
        episode_lists.store("oldyummy", anime_id, videos, started)  # до кадра и рассылки: люди увидят новую серию
        numbers = (source_episodes.episode_number(v.get("number")) for v in videos
                   if isinstance(v, dict) and not source_filters.unplayable_player_url(v.get("iframe_url") or ""))
        return Found(max((n for n in numbers if n and n > 0), default=0), len(videos))

    return await routing.routed("oldyummy", "new episodes", run, TIMEOUT)


def _same(value: Any, mal_id: int) -> bool:
    """Номер MAL записи поиска совпал с номером тайтла."""
    try:
        return int(value) == mal_id
    except (TypeError, ValueError):
        return False
