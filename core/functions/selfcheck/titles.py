"""
Самопроверка (П18): тайтлы проб — по два на вид плеера и источник.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Тайтл — номер MAL и русское название: панель показывает оба, источники ищут по названию (совпавший MAL id — вперёд).
Подобраны по записанным ответам (П18 §2 и §13) и одному живому кругу (15.12, по OK ведущего): давно вышедшие, у вида
или источника — не в одной озвучке. Откуда каждый:
- Kodik: «Тетрадь смерти» 1535 — по проекту (§2); «Ван-Пис» 21 играл в Kodik на взгляде прода П24 (15.12).
- CVH: «Фрирен» 52991 и «Ван-Пис» 21 — оба с честными заголовками: плейлист 560 и 3771 записей, видео 200 и поток
  (scratch/cvh_facts, 15.12).
- VK: «Девочки дня» 37589 — играл в VK на взгляде прода П24 (озвучка AliveDub). Кадры VK редки: второго тайтла с
  кадром VK в записях нет (у пяти самых открываемых тайтлов кадров VK нет, 15.12), слот «Ван-Пис» 21 даёт unknown.
  Поэтому проба VK сама VK не выключает: fail — только если не прошли оба. Поломку VK у зрителей ведёт H2 с плашкой
  (правило куратора); окно зрителей (сеть и 5xx) VK выключает по-прежнему. Найдётся тайтл с кадром VK — поставить.
- yummy_anime и oldyummy: 52991 и 21 — оба играли на взглядах; кадр CVH 52991 — из списка yummy (ru.yummyani.me).
- anilibria и sameband — без кадров, только для панели. Номера MAL в их выдаче нет: проба берёт первый результат и
  проверяет путь источника, а не сам тайтл. anilibria: 52991 и 21 — первыми из 2 и из 3 (живой круг). sameband: поиск
  52991 находил его 2-й сезон (29.11); по 37589 первым идёт другой тайтл («Очумелые ручки»), путь до видео проходит;
  «Тетрадь смерти» и «Ван-Пис» поиск sameband не находит (15.12).
Тайтл перестал проходить при живом втором — через 12 кругов отметка «Заменить тайтл пробы» (rules.py, Д).
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Title:
    """Тайтл пробы: номер MAL и название — оно же запрос поиска у источника."""

    mal_id: int
    name: str


DEATH_NOTE = Title(1535, "Тетрадь смерти")
ONE_PIECE = Title(21, "Ван-Пис")
FRIEREN = Title(52991, "Провожающая в последний путь Фрирен")
GIRLS_OF_THE_DAY = Title(37589, "Девочки дня")

PLAYERS: dict[str, tuple[Title, Title]] = {
    "kodik": (DEATH_NOTE, ONE_PIECE),
    "cvh": (FRIEREN, ONE_PIECE),
    "vk": (GIRLS_OF_THE_DAY, ONE_PIECE),
}
SOURCES: dict[str, tuple[Title, Title]] = {
    "yummy_anime": (FRIEREN, ONE_PIECE),
    "oldyummy": (FRIEREN, ONE_PIECE),
    "anilibria": (FRIEREN, ONE_PIECE),
    "sameband": (FRIEREN, GIRLS_OF_THE_DAY),
}


def name_of(mal_id: int) -> str:
    """Название тайтла пробы по номеру MAL; не тайтл пробы — пусто."""
    every = [title for pair in (*PLAYERS.values(), *SOURCES.values()) for title in pair]
    return next((title.name for title in every if title.mal_id == mal_id), "")
