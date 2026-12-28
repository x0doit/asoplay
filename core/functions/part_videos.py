"""
Видео частей тайтла: правило склейки по номерам и длинам видео (core/functions/title_parts.py).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть — номера по возрастанию с их видео, как в списке видео тайтла у источника. Склейка — когда сумма последних
номеров частей равна числу серий карточки MAL. Наборы видео частей сравниваются по видео с известной длиной; нет таких
ни у одной части — по адресам всех видео. Наборы одинаковы (источник положил в каждую часть всё) — часть берёт видео
длины своей первой озвучки, ±10 %, и свои видео без длины; видео без длины, общее для частей, не берётся. Первая
озвучка — в первом номере части, в порядке /src/dubs: играемая, не субтитры, с длиной. Нет её, первые озвучки частей
в одной группе или у номера не осталось играемых видео — склейки нет. Наборы разные — серии частей подряд как есть.
"""
from __future__ import annotations

import re
from collections import Counter
from itertools import combinations

from core.functions import source_filters
from core.functions.player_hosts import iframe_preference_score

NEAR = 0.10  # видео в группе первой озвучки части: длина в пределах ±10 % её длины

Numbers = list[tuple[int, list[dict]]]  # номера части по возрастанию с их видео


def _length(video: dict) -> float:
    """Длина видео в секундах; нет её или не число — 0."""
    try:
        return max(float(video.get("duration") or 0), 0.0)
    except (TypeError, ValueError):
        return 0.0


def _address(video: dict) -> str:
    """Адрес плеера видео без схемы: видео частей сравниваются по нему."""
    return re.sub(r"^https?:", "", (video.get("iframe_url") or "").strip())


def _playable(video: dict) -> bool:
    """Плеер видео сыграет: не снят и не выключен (source_filters.unplayable_player_url)."""
    return not source_filters.unplayable_player_url(video.get("iframe_url") or "")


def _subtitles(video: dict) -> bool:
    """Субтитры, а не озвучка: в имени есть «субтитры», как у страницы."""
    data = video.get("data") or {}
    return "субтитры" in str(data.get("dubbing") or data.get("player") or "").lower()


def _near(length: float, reference: float) -> bool:
    """Длина length в группе длины reference (±NEAR от неё)."""
    return abs(length - reference) <= NEAR * reference


def first_dub(numbers: Numbers) -> float | None:
    """Длина первой озвучки части: в первом номере — первая в порядке /src/dubs (Alloha после Kodik и CVH, VK
    последней, внутри — порядок источника) играемая, не субтитры, с длиной; нет такой — None."""
    def rank(video: dict) -> int:
        """Место озвучки видео в /src/dubs (source_filters.dub_rank)."""
        url = video.get("iframe_url") or ""
        return source_filters.dub_rank(iframe_preference_score(url), url)

    found = sorted((v for v in numbers[0][1] if _playable(v) and not _subtitles(v) and _length(v)), key=rank)
    return _length(found[0]) if found else None


def _addresses(numbers: Numbers, with_length: bool) -> frozenset[str]:
    """Адреса играемых видео части; with_length — только видео с длиной."""
    return frozenset(_address(v) for _num, videos in numbers for v in videos
                     if _playable(v) and (_length(v) or not with_length))


def same_videos(parts: list[Numbers]) -> bool:
    """Видео частей одни и те же: одинаковы наборы играемых видео с длиной; таких нет ни у одной части — наборы всех
    играемых видео, по адресам."""
    sets = {_addresses(numbers, True) for numbers in parts}
    if sets == {frozenset()}:
        sets = {_addresses(numbers, False) for numbers in parts}
    return len(sets) == 1


def divide(parts: list[Numbers]) -> list[Numbers] | None:
    """Часть берёт видео длины своей первой озвучки (±NEAR) и свои видео без длины; видео без длины, общее для частей,
    не берётся. Нет первой озвучки с длиной, первые озвучки двух частей в одной группе или у номера не осталось
    играемых видео — None."""
    firsts = [first_dub(numbers) for numbers in parts]
    if None in firsts or any(_near(a, b) or _near(b, a) for a, b in combinations(firsts, 2)):
        return None
    without_length = Counter(address for numbers in parts
                             for address in {_address(v) for _num, videos in numbers for v in videos if not _length(v)})
    divided = []
    for numbers, first in zip(parts, firsts):
        kept_numbers = []
        for num, videos in numbers:
            kept = [v for v in videos if (_near(_length(v), first) if _length(v) else without_length[_address(v)] == 1)]
            if not any(_playable(v) for v in kept):
                return None
            kept_numbers.append((num, kept))
        divided.append(kept_numbers)
    return divided


def join(parts: list[Numbers], mal_episodes: int) -> list[tuple[int, int, list[dict]]] | None:
    """Серии частей подряд: [(номер, номер части, видео), …], номер сдвинут на последние номера частей до неё. Сумма
    последних номеров не равна mal_episodes, у части нет номеров или видео частей одни и те же, а длины их не
    разделяют (divide), — None."""
    if not mal_episodes or not all(parts) or sum(numbers[-1][0] for numbers in parts) != mal_episodes:
        return None
    if same_videos(parts):
        parts = divide(parts)
        if parts is None:
            return None
    joined: list[tuple[int, int, list[dict]]] = []
    offset = 0
    for index, numbers in enumerate(parts):
        joined += [(offset + num, index, videos) for num, videos in numbers]
        offset += numbers[-1][0]
    return joined
