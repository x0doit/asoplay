"""
Самопроверка (П18): что знает автомат — пробы, цели и группы, смены за круг.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Цель — вид плеера или источник. Её поля до gives_frames пишутся в строку selfcheck (state.py), остальные живут в
памяти: после перезапуска их даёт первый круг. Группа — виды плеера (players) или источники (sources): в её
пределах решаются «наша сторона» и «последний работающий» (rules.py).
"""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class TitleProbe:
    """Проба одного тайтла: ok, fail или unknown (проба не разобрала ответ); код и время — для панели."""

    mal_id: int
    result: str
    status: str = ""
    ms: int = 0


@dataclass(frozen=True)
class Probe:
    """Проба цели за круг; у источника frames — есть ли в ответе видео с адресом кадра (None — ответа нет)."""

    titles: tuple[TitleProbe, ...]
    frames: bool | None = None

    @property
    def outcome(self) -> str:
        """ok — прошёл хоть один тайтл; fail — не прошли все; иначе unknown: в счёт не идёт."""
        results = [item.result for item in self.titles]
        if "ok" in results:
            return "ok"
        return "fail" if results and all(result == "fail" for result in results) else "unknown"


@dataclass
class Target:
    """Вид плеера или источник глазами автомата: поля до gives_frames — в строке selfcheck, остальные — в памяти."""

    name: str
    state: str = "on"  # on | off_auto; «Выключен вручную» решает панель, не автомат
    reason: str | None = None  # у off_auto — probe_failed, viewers_failed или flapping
    trial: bool = False  # у on — «Включён пробно»
    since: int = 0
    history: list[dict] = field(default_factory=list)
    auto_offs: list[int] = field(default_factory=list)
    gives_frames: bool = True
    fails: int = 0
    oks: int = 0
    title_fails: dict[int, int] = field(default_factory=dict)
    title_oks: dict[int, int] = field(default_factory=dict)
    held: bool = False
    stale_title: int | None = None

    def label(self) -> str:
        """Состояние для журнала: on, on (trial), off_auto (probe_failed)."""
        if self.state == "on":
            return "on (trial)" if self.trial else "on"
        return f"{self.state} ({self.reason})"


@dataclass
class Group:
    """Виды плеера (players) или источники (sources) и с какого времени у группы «Сбой на нашей стороне»."""

    what: str
    targets: dict[str, Target]
    our_side: int | None = None


@dataclass(frozen=True)
class Change:
    """Смена за круг — строка журнала, запись строки selfcheck и admin_changed; kind: state, held, our_side, frames,
    stale."""

    what: str
    name: str
    kind: str
    text: str
