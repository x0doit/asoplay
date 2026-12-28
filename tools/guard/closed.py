"""
Сторожам: закрытая часть core/closed/ лежит вне git (.gitignore), её файлы сторожа не читают.

Автор: Чепела Даниэль Максимович.

Сторожа, что обходят папки сами (decls, docblocks, header_urls, imports, lines, а без git — alias_attrs и
dead_patches), прочли бы и её: её имена ушли бы в снимки tools/guard/baseline, а они в git. Признак — путь от корня
проекта.
"""
from __future__ import annotations

from pathlib import PurePath

PARTS = ("core", "closed")


def closed(rel: PurePath) -> bool:
    """Путь от корня проекта лежит в core/closed/."""
    return tuple(rel.parts[:2]) == PARTS
