"""
Фильтры найденного у источников: год, имена озвучек, неиграбельные и VK-плееры, реклама.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Общие для маршрутов /src/… (core/api/sections/sources) и своих источников (core/functions/native_sources.py). VK —
последний выбор: такие озвучки идут после всех остальных, а сырые страницы VK без id видео отбрасываются
(core/functions/player_hosts.py); озвучки с плеером Alloha — после Kodik и CVH, перед VK. Плеер озвучки — лучший из
тех, что сыграют серию (choose_players). Видео проходят через фильтр рекламы (core/classes/adblock).
"""
from __future__ import annotations

import asyncio
import re as _re

from core.classes.adblock import engine as adblock
from core.functions import site_settings
from core.functions.player_hosts import (
    VK_SCORE, iframe_preference_score, is_disabled_player_url, is_retired_player_url, player_kind, vk_video_ref,
)


def filter_by_year(results: list[dict], year: int | None) -> list[dict]:
    """Результаты на год ±1 от year, без года — тоже; не осталось ни одного — все как были."""
    if not year:
        return results

    def _y(x):
        """Год результата числом; нет его или не число — 0."""
        try:
            return int(str(x.get("year") or 0))
        except (TypeError, ValueError):
            return 0

    filtered = [r for r in results if _y(r) == 0 or abs(_y(r) - year) <= 1]
    return filtered or results


def norm_dub_name(name: str) -> str:
    """Имя озвучки для сравнения: без «Озвучка», «Субтитры» и пометок языка, без знаков, строчными."""
    s = (name or "").lower().strip()
    for prefix in ("озвучка ", "субтитры ", "оригинал ", "original ", "voice ", "sub "):
        if s.startswith(prefix):
            s = s[len(prefix):]
    s = _re.sub(r"\((ru|en|jp|ja|рус|русс?кий|англ\w*|яп\w*)\)", "", s)
    s = _re.sub(r"[^\w\s]+", " ", s)
    s = _re.sub(r"\s+", " ", s).strip()
    return s


def unplayable_player_url(url: str) -> bool:
    """Плеер, который не сыграть: снятый хост (страница плеера и его видео, player_hosts.RETIRED_HOSTS), выключенный
    хост, кроме VK со ссылкой на видео, и вид плеера, выключенный в панели (players_off)."""
    # VK plays only through the clean frame, which needs the owner/video ids.
    return (is_retired_player_url(url) or (is_disabled_player_url(url) and not vk_video_ref(url))
            or site_settings.player_off(url))


def dub_rank(score: int, url: str) -> int:
    """Место озвучки по её плееру: обычные — 0, Alloha — 1 (после Kodik и CVH), VK — 2 (последний выбор)."""
    if score <= VK_SCORE:
        return 2
    return 1 if player_kind(url) == "alloha" else 0


async def choose_players(groups: dict, first_playable=None) -> list[tuple]:
    """Плеер каждой озвучки, который сыграет серию. groups — {озвучка: [(адрес плеера, что угодно), …]} в порядке
    источника. Плееры озвучки — от лучшей оценки (iframe_preference_score), при равной — в порядке источника;
    first_playable(адреса) — номер первого, что сыграет, или None (core/modules/player/cvh_check.py: кадр CVH без
    видео серии пропускается); не задан — первый. Ответ — [(озвучка, оценка, (адрес, что угодно), следующие за ним
    плееры), …] в порядке озвучек, Alloha — после остальных, VK — последними (dub_rank), порядок внутри групп
    прежний; озвучка, у которой не сыграет ни один, выпадает."""
    ranked = {identity: sorted(players, key=lambda player: -iframe_preference_score(player[0]))
              for identity, players in groups.items()}

    async def pick(players: list) -> int | None:
        """Номер плеера озвучки, который сыграет серию; ни одного — None."""
        return await first_playable([url for url, _payload in players]) if first_playable else 0

    picks = await asyncio.gather(*(pick(players) for players in ranked.values()))
    chosen = {identity: (players[number], players[number + 1:])
              for (identity, players), number in zip(ranked.items(), picks) if number is not None}
    scores = {identity: iframe_preference_score(player[0]) for identity, (player, _later) in chosen.items()}
    order = sorted(chosen, key=lambda identity: dub_rank(scores[identity], chosen[identity][0][0]))
    return [(identity, scores[identity], *chosen[identity]) for identity in order]


async def filter_source_videos(videos: list[dict]) -> list[dict]:
    """Видео без неиграбельных плееров — через фильтр рекламы."""
    return await adblock.filter_videos([
        video for video in videos if not unplayable_player_url(video.get("url", ""))
    ])
