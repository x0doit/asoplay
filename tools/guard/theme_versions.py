"""
Сторож темы: версии адресов даёт только тема — ни одного ручного ?v=, каждый импорт модуля есть в importmap, каждый
файл CSS — в наборе assets.json.

Автор: Чепела Даниэль Максимович.

Версию файла (sha256 содержимого) подставляет core/functions/theme.py: importmap и modulepreload в оболочке, адреса
наборов и файлов. Ручная версия в спецификаторе импорта даёт второй адрес того же модуля, а с ним вторую копию —
со своим состоянием (так было с realtime.js). Сторож читает design/EDDAS/js своим, более широким разбором, чем тема:
  - спецификаторы import … from, import "…", export … from и import(…): ни одного «?», только относительные
    («./», «../»): абсолютный адрес importmap не знает; import() — только строкой, без шаблона;
  - файл, куда ведёт импорт, есть, и он в графе темы (theme_build.module_graph), то есть в importmap;
  - в оболочке (design/EDDAS/index.html) и манифесте приложения — ни ?v=, ни адресов /design/EDDAS/ мимо подстановок;
    наборы и входы подстановок есть в assets.json;
  - CSS: каждый файл design/EDDAS/css/** есть в наборе assets.json (иначе он не подключится), ни один — дважды в
    одном наборе, и каждый обязательный файл набора есть на диске.
Базы нет.

    python -B tools/guard/theme_versions.py
"""
from __future__ import annotations

import posixpath
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from core.functions import theme, theme_build  # noqa: E402 — корень проекта в пути выше

THEME = ROOT / "design" / "EDDAS"
# Шире, чем в теме: любой from "…", import "…" и import(…) — со строкой в любых кавычках или без строки
SPECIFIERS = re.compile(r"""\bfrom\s*(["'`])(?P<a>[^"'`]*)\1|\bimport\s*(["'`])(?P<b>[^"'`]*)\3"""
                        r"""|\bimport\s*\(\s*(?:(["'`])(?P<c>[^"'`]*)\5|(?P<raw>[^\s)]))""")
TEMPLATES = ("index.html", "manifest.webmanifest")
PLACEHOLDER = re.compile(r"\{(asset|modules|file):([\w./-]+)\}")


def scan(rel: str) -> list[tuple[str, str, bool]]:
    """Импорты модуля rel: (спецификатор, вид, шаблон ли), вид — "static" или "lazy"."""
    found = []
    for m in SPECIFIERS.finditer((THEME / rel).read_text(encoding="utf-8")):
        if m.group("raw") is not None:
            found.append((m.group(0), "lazy", True))
        elif m.group("c") is not None:
            found.append((m.group("c"), "lazy", m.group(5) == "`"))
        else:
            quote = m.group(1) if m.group("a") is not None else m.group(3)
            found.append((m.group("a") if m.group("a") is not None else m.group("b"), "static", quote == "`"))
    return found


def check_modules(problems: list[str]) -> tuple[int, int, int]:
    """Модули темы: ручные версии, неотносительные и шаблонные спецификаторы, импорты вне importmap."""
    entries = theme.manifest()["js"]
    mapped: set[str] = set()
    for entry in entries.values():
        static, lazy = theme_build.module_graph(theme.THEME, entry)
        mapped |= set(static) | set(lazy)
    modules = sorted(p.relative_to(THEME).as_posix() for p in (THEME / "js").rglob("*.js"))
    count = 0
    for rel in modules:
        for spec, kind, template in scan(rel):
            count += 1
            where = f"{rel}: {kind} {spec!r}"
            if template:
                problems.append(f"{where} — import() без строки: importmap его не знает")
                continue
            if "?" in spec:
                problems.append(f"{where} — ручная версия: версию даёт тема")
            if not spec.startswith(("./", "../")):
                problems.append(f"{where} — не относительный: importmap знает только адреса темы")
                continue
            target = posixpath.normpath(posixpath.join(posixpath.dirname(rel), spec.split("?")[0]))
            if not (THEME / target).is_file():
                problems.append(f"{where} — файла {target} нет")
            elif rel in mapped and target not in mapped:
                problems.append(f"{where} — {target} не в importmap: разбор темы его не видит")
    outside = [rel for rel in modules if rel not in mapped]
    return len(modules), count, len(outside)


def check_templates(problems: list[str]) -> None:
    """Оболочка и манифест приложения: ни ?v=, ни адресов темы мимо подстановок; подстановки — из assets.json."""
    sets = theme.manifest()
    for rel in TEMPLATES:
        text = (THEME / rel).read_text(encoding="utf-8")
        for number, line in enumerate(text.splitlines(), 1):
            if "?v=" in line:
                problems.append(f"{rel}:{number} — ручная версия: версию даёт подстановка")
            if f"{theme.URL}/" in line:
                problems.append(f"{rel}:{number} — адрес темы мимо подстановки")
        for kind, name in PLACEHOLDER.findall(text):
            group, _, set_name = name.partition("/")
            if kind != "file" and set_name not in sets.get(group, {}):
                problems.append(f"{rel}: {{{kind}:{name}}} — набора нет в assets.json")


def check_styles(problems: list[str]) -> int:
    """Файлы CSS темы и наборы assets.json: каждый файл — в наборе, без повторов в наборе, обязательные — на диске."""
    listed: set[str] = set()
    for set_name, items in theme.manifest()["css"].items():
        seen: set[str] = set()
        for item in items:
            rel, optional = (item, False) if isinstance(item, str) else (item["file"], item.get("optional", False))
            if rel in seen:
                problems.append(f"assets.json: {rel} дважды в наборе {set_name}")
            seen.add(rel)
            if not optional and not (THEME / rel).is_file():
                problems.append(f"assets.json: {rel} из набора {set_name} — файла нет")
        listed |= seen
    files = sorted(p.relative_to(THEME).as_posix() for p in (THEME / "css").rglob("*.css"))
    for rel in files:
        if rel not in listed:
            problems.append(f"{rel} — ни в одном наборе assets.json: не подключится")
    return len(files)


def main() -> int:
    """Проверить модули, шаблоны и CSS темы; выход 1 — если есть нарушения."""
    problems: list[str] = []
    modules, count, outside = check_modules(problems)
    check_templates(problems)
    styles = check_styles(problems)
    for line in problems:
        print("НАРУШЕНИЕ:", line)
    hand = sum("ручная версия" in p for p in problems)
    print(f"theme: {modules} modules, {count} imports, {outside} outside the graph, {styles} css files, "
          f"{hand} hand versions, {len(problems)} problems")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
