"""
Списки источников видео сходятся: что грузит сервер, что показывает панель Anime Social и что перебирает плеер.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Сервер грузит скрейперы anicli-api ANICLI и свои клиенты NATIVE (core/functions/source_registry.py), панель включает
и упорядочивает SOURCES (core/functions/site_settings.py), а плеер, пока порядок панели не пришёл, перебирает
DEFAULT_SOURCE_ORDER (design/EDDAS/js/player/settings.js). Источник не из всех трёх списков сервер грузил бы зря,
панель не могла бы выключить или плеер не спросил бы. Сравниваются множества id, порядок — нет. Свои плееры команд
озвучки (OWN_SOURCES, design/EDDAS/js/shared/dub-names.js) — только из источников панели, но не у каждого источника
есть своя команда: там подмножество. Иначе любимая озвучка первой искала бы несуществующий источник (400).
"""
import re
import unittest
from pathlib import Path

from core.functions import site_settings, source_registry

ROOT = Path(__file__).resolve().parents[2]
PLAYER_SETTINGS = ROOT / "design" / "EDDAS" / "js" / "player" / "settings.js"
DEFAULT_ORDER = re.compile(r"\bconst DEFAULT_SOURCE_ORDER\s*=\s*\[([^\]]*)\]")
DUB_NAMES = ROOT / "design" / "EDDAS" / "js" / "shared" / "dub-names.js"
OWN_BLOCK = re.compile(r"\bconst OWN_SOURCES\s*=\s*\[(.*?)\n\];", re.S)
OWN_PAIR_ID = re.compile(r"""\]\s*,\s*["']([^"']+)["']\s*\]""")  # [[«слова команды»…], "id"] — id второй


def panel_sources() -> set[str]:
    """Id источников панели: ключи site_settings.SOURCES."""
    return {sid for sid, _name in site_settings.SOURCES}


def player_default_order() -> list[str]:
    """Id из DEFAULT_SOURCE_ORDER плеера по порядку; списка в файле нет — провал проверки."""
    found = DEFAULT_ORDER.search(PLAYER_SETTINGS.read_text(encoding="utf-8"))
    if found is None:
        raise AssertionError("design/EDDAS/js/player/settings.js: нет const DEFAULT_SOURCE_ORDER = [...]")
    return re.findall(r"""["']([^"']*)["']""", found.group(1))


def own_player_sources() -> set[str]:
    """Id источников из OWN_SOURCES (свои плееры команд озвучки, dub-names.js); блока в файле нет — провал проверки."""
    found = OWN_BLOCK.search(DUB_NAMES.read_text(encoding="utf-8"))
    if found is None:
        raise AssertionError("design/EDDAS/js/shared/dub-names.js: нет const OWN_SOURCES = [...]")
    return set(OWN_PAIR_ID.findall(found.group(1)))


class SourceParity(unittest.TestCase):
    def test_the_server_loads_exactly_the_panel_sources(self):
        loaded = set(source_registry.ANICLI) | set(source_registry.NATIVE)
        self.assertEqual(loaded, panel_sources(),
                         "ANICLI и NATIVE (source_registry.py) расходятся с SOURCES (site_settings.py)")

    def test_the_player_default_order_has_exactly_the_panel_sources(self):
        self.assertEqual(set(player_default_order()), panel_sources(),
                         "DEFAULT_SOURCE_ORDER (design/EDDAS/js/player/settings.js) расходится с SOURCES "
                         "(site_settings.py)")

    def test_own_player_sources_are_panel_sources(self):
        own = own_player_sources()
        self.assertTrue(own, "OWN_SOURCES (dub-names.js): не найдено ни одной пары [команда, id]")
        self.assertEqual(own - panel_sources(), set(),
                         "OWN_SOURCES (design/EDDAS/js/shared/dub-names.js) называет источник не из SOURCES "
                         "(site_settings.py)")


if __name__ == "__main__":
    unittest.main()
