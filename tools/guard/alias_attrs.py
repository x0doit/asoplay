"""
Сторож: каждое «псевдоним.имя» модуля core.* и каждое «from core.x import имя» находятся среди имён этого модуля —
статически, по AST, без импорта.

Автор: Чепела Даниэль Максимович.

Где: core/ (без tests и closed) и tools/ (без guard/baseline) — файлы git (ls-files -co --exclude-standard), без git —
все *.py. Псевдоним модуля — имя из from core.x import y [as z], если есть core/x/y.py или core/x/y/__init__.py, и из
import core.x.y as z; на верхнем уровне файла и внутри функции (тогда — в её области). Имена модуля: def, class,
цели присваиваний (и внутри if, try, with, for верхнего уровня), import, global внутри функций; у пакета — ещё его
подмодули (alias_attrs_names.py). Проверяются чтение и запись (крючки вида video_reports.announce = …), цепочки через
пакет (псевдоним.подмодуль.имя — по звеньям) и from core.x import имя на любом уровне: внутри функции такой импорт
падает только при вызове. Имя псевдонима, связанное в функции своё (параметр, присваивание, for, with, except,
comprehension), там значит своё — пропуск (области — alias_attrs_check.py). Красный: имени или модуля нет; псевдоним
переприсвоен; форма, которую сторож не понимает («не поддерживается»: import core.x без as, from core.x import *,
относительный импорт, модуль с __getattr__).

    python -B tools/guard/alias_attrs.py
"""
from __future__ import annotations

import ast
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # только для инструмента: соседние части сторожа
from alias_attrs_check import Check  # noqa: E402
from alias_attrs_names import ROOT  # noqa: E402
from closed import PARTS as CLOSED  # noqa: E402

SKIP = (("core", "tests"), ("tools", "guard", "baseline"), CLOSED)  # CLOSED — core/closed, вне git


def files() -> list[Path]:
    """Файлы для проверки: из git, без него — все *.py; без core/tests и tools/guard/baseline."""
    try:
        listed = subprocess.run(["git", "ls-files", "-co", "--exclude-standard", "--", "core", "tools"], cwd=ROOT,
                                capture_output=True, text=True, check=True).stdout.split("\n")
        paths = [ROOT / f for f in listed if f.endswith(".py")]
    except (OSError, subprocess.CalledProcessError):
        paths = [p for base in ("core", "tools") for p in (ROOT / base).rglob("*.py")]
    out = []
    for path in paths:
        parts = path.relative_to(ROOT).parts
        if path.is_file() and not any(parts[:len(skip)] == skip for skip in SKIP):
            out.append(path)
    return sorted(out)


def main() -> int:
    report = {"aliases": 0, "uses": 0, "chains": 0, "from_imports": 0, "unknown": [], "unsupported": [], "rebound": []}
    checked = files()
    for path in checked:
        Check(path.relative_to(ROOT).as_posix(), report).visit(ast.parse(path.read_text(encoding="utf-8")))
    for kind in ("unknown", "unsupported", "rebound"):
        for line in report[kind]:
            print(line)
    bad = len(report["unknown"]) + len(report["unsupported"]) + len(report["rebound"])
    print(f"attrs: {len(checked)} files, {report['aliases']} aliases, {report['uses']} uses, "
          f"{report['chains']} chains, {report['from_imports']} from-imports, {len(report['unknown'])} unknown, "
          f"{len(report['unsupported'])} unsupported, {len(report['rebound'])} rebound")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
