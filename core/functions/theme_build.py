"""
Сборка темы EDDAS: граф модулей (статические импорты и import() от входа — importmap, таблица ленивых частей и
modulepreload оболочки) и тело набора CSS.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Поколения, сбои и подстановки — core/functions/theme.py: корень темы, адреса файлов с версией и перепись url() он
передаёт сюда сам, так что этот модуль его не импортирует. Спецификаторы импортов — относительные и строкой; других
нет, за этим следит сторож tools/guard/theme_versions.py.
"""
from __future__ import annotations

import json
import logging
import posixpath
import re
from pathlib import Path
from typing import Callable

log = logging.getLogger("asoplay.theme")

_STATIC = re.compile(r"""\b(?:import|export)\b[^"';]*?\bfrom\s*["'](\.{1,2}/[^"'?]+)[^"']*["']"""
                     r"""|\bimport\s*["'](\.{1,2}/[^"'?]+)[^"']*["']""")
_DYNAMIC = re.compile(r"""\bimport\s*\(\s*["'](\.{1,2}/[^"'?]+)[^"']*["']\s*\)""")
_CSS_URL = re.compile(r"""url\(\s*(['"]?)([^'")]+?)\1\s*\)""")


def imports(root: Path, rel: str) -> tuple[list[str], list[str]]:
    """Модули, которые файл rel темы root берёт статическим импортом и через import(): пути от корня темы."""
    text = (root / rel).read_text(encoding="utf-8")
    here = posixpath.dirname(rel)
    static = [posixpath.normpath(posixpath.join(here, m.group(1) or m.group(2))) for m in _STATIC.finditer(text)]
    dynamic = [posixpath.normpath(posixpath.join(here, m.group(1))) for m in _DYNAMIC.finditer(text)]
    return static, dynamic


def module_graph(root: Path, entry: str) -> tuple[list[str], list[str]]:
    """Модули от входа: (статические — вход первым, в порядке обнаружения; взятые только через import())."""
    static: list[str] = []
    dynamic: list[str] = []
    queue = [(entry, True)]
    while queue:
        rel, eager = queue.pop(0)
        if rel in static or (not eager and rel in dynamic):
            continue
        if not (root / rel).is_file():
            log.warning("Theme module %s is imported but missing", rel)
            continue
        if eager:
            static.append(rel)
            if rel in dynamic:
                dynamic.remove(rel)
        else:
            dynamic.append(rel)
        found, lazy = imports(root, rel)
        queue += [(m, eager) for m in found] + [(m, False) for m in lazy]
    return static, [rel for rel in dynamic if rel not in static]


def lazy_parts(root: Path, static: list[str], dynamic: list[str]) -> dict[str, list[str]]:
    """Части для import(): цель каждого import() в графе (не из статической части страницы) → она сама и всё, что она
    тянет статическими импортами, кроме статической части страницы (та уже загружена), в порядке обнаружения.
    import() внутри части — своя часть."""
    have = set(static)
    targets: list[str] = []
    for rel in static + dynamic:
        targets += [t for t in imports(root, rel)[1] if t not in have and t not in targets and (root / t).is_file()]
    parts: dict[str, list[str]] = {}
    for target in targets:
        part, queue = [], [target]
        while queue:
            rel = queue.pop(0)
            if rel in have or rel in part or not (root / rel).is_file():
                continue
            part.append(rel)
            queue += imports(root, rel)[0]
        parts[target] = part
    return parts


def tags(root: Path, url: str, entry: str, file_url: Callable[[str], str]) -> str:
    """importmap всех модулей от входа, таблица ленивых частей #av-lazy-parts (модуль import() → адреса с версией его
    части: js/shared/lazy.js ставит на них modulepreload, и часть грузится одной волной) и modulepreload статических;
    file_url даёт адрес файла с версией."""
    static, dynamic = module_graph(root, entry)
    mapped = {f"{url}/{rel}": file_url(rel) for rel in static + dynamic}
    parts = {f"{url}/{rel}": [file_url(m) for m in part] for rel, part in lazy_parts(root, static, dynamic).items()}
    preload = "\n".join(f'<link rel="modulepreload" href="{file_url(rel)}" />' for rel in static)
    table = json.dumps(parts, separators=(",", ":")).replace("</", "<\\/")
    return (f'<script type="importmap">{json.dumps({"imports": mapped}, separators=(",", ":"))}</script>\n'
            f'<script type="application/json" id="av-lazy-parts">{table}</script>\n{preload}')


def absolute_urls(css: str, base: str, root: Path, file_url: Callable[[str], str]) -> str:
    """url() файла base — в абсолютные адреса темы root с версией; data:, внешние и абсолютные — как есть."""
    def swap(found: re.Match) -> str:
        """Один url(): относительный путь от папки файла — в адрес темы."""
        target = found.group(2).strip()
        if target.startswith(("data:", "http:", "https:", "//", "/", "#")):
            return found.group(0)
        path, _, fragment = target.partition("#")
        rel = posixpath.normpath(posixpath.join(posixpath.dirname(base), path.split("?")[0]))
        if not (root / rel).is_file():
            return found.group(0)
        return f'url("{file_url(rel)}{"#" + fragment if fragment else ""}")'
    return _CSS_URL.sub(swap, css)


def bundle_body(name: str, items: list, root: Path, rewrite: Callable[[str, str], str]) -> str:
    """Тело набора name: файлы items по порядку, url() — через rewrite; необязательного нет — без него, со строкой
    в журнале."""
    parts = []
    for item in items:
        rel, optional = (item, False) if isinstance(item, str) else (item["file"], bool(item.get("optional")))
        if optional and not (root / rel).is_file():
            log.warning("Theme bundle %s goes without %s: the file is missing", name, rel)
            continue
        parts.append(f"/* {rel} */\n" + rewrite((root / rel).read_text(encoding="utf-8"), rel))
    return "\n".join(parts)
