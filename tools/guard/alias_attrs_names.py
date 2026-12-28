"""
Сторож attrs, часть: файл модуля core.* и имена этого модуля — по AST, без импорта (вход — tools/guard/alias_attrs.py).

Автор: Чепела Даниэль Максимович.

Имена модуля: def, class, цели присваиваний (и внутри if, try, with, for верхнего уровня), import, global внутри
функций; у пакета — ещё его подмодули. Тела функций, классов, lambda и comprehension — свои области: их имена — не
имена модуля.
"""
from __future__ import annotations

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
_names: dict[str, set[str]] = {}


def module_file(dotted: str) -> Path | None:
    """Файл модуля core.x.y: core/x/y.py или core/x/y/__init__.py; нет — None."""
    path = ROOT.joinpath(*dotted.split("."))
    if path.with_suffix(".py").is_file():
        return path.with_suffix(".py")
    return path / "__init__.py" if (path / "__init__.py").is_file() else None


def _bound(node: ast.AST) -> set[str]:
    """Имена, которые связывает один оператор верхнего уровня (и вложенные в него if, try, with, for); тела
    функций, классов, lambda и comprehension — свои области, в них не заходим."""
    out, stack = set(), [node]
    while stack:
        sub = stack.pop()
        if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            out.add(sub.name)
            continue
        if isinstance(sub, (ast.Lambda, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            continue
        if isinstance(sub, ast.Name) and isinstance(sub.ctx, ast.Store):
            out.add(sub.id)
        elif isinstance(sub, (ast.Import, ast.ImportFrom)):
            out |= {(a.asname or a.name).split(".")[0] for a in sub.names}
        stack.extend(ast.iter_child_nodes(sub))
    return out


def names_of(dotted: str) -> set[str]:
    """Имена верхнего уровня модуля (и global из функций, и подмодули пакета)."""
    if dotted not in _names:
        path = module_file(dotted)
        tree = ast.parse(path.read_text(encoding="utf-8"))
        found: set[str] = set()
        for node in tree.body:
            if not isinstance(node, (ast.Expr, ast.Pass)):
                found |= _bound(node)
        found |= {n for sub in ast.walk(tree) if isinstance(sub, ast.Global) for n in sub.names}
        if path.name == "__init__.py":
            found |= {p.stem for p in path.parent.glob("*.py") if p.stem != "__init__"}
            found |= {p.name for p in path.parent.iterdir() if (p / "__init__.py").is_file()}
        _names[dotted] = found
    return _names[dotted]
