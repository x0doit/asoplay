"""
Сторож dead_patches, часть: кто читает имена модулей core.* в момент вызова — по AST, без импорта
(вход — tools/guard/dead_patches.py).

Автор: Чепела Даниэль Максимович.

Читатель имени n модуля m — только то, что читает его при вызове: голое n внутри функции, метода или lambda самого m
(глобальное: не параметр, не местное; тело класса методам не видно), а где угодно в коде приложения — m_alias.n,
getattr(m_alias, "n") и from m import n внутри функции. Верхний уровень модуля, тела классов на нём, декораторы,
значения по умолчанию и аннотации снимаются при импорте — не читатели. m_alias — псевдоним, цепочка через пакет или
модуль, импортированный в модуль (player.config → core.config.config). getattr(m_alias, переменная) при вызове —
динамическое чтение m: какие имена, не видно.
"""
from __future__ import annotations

import ast
from collections import defaultdict
from pathlib import Path
from typing import NamedTuple

from alias_attrs_check import Check
from alias_attrs_names import ROOT, module_file

FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)
_bindings: dict[str, dict[str, tuple[str, str, str]]] = {}


class Read(NamedTuple):
    """Одно чтение: модуль-читатель, функция (или класс) верхнего уровня в нём, вид, место."""
    module: str
    function: str
    kind: str
    at: str


def bindings(dotted: str) -> dict[str, tuple[str, str, str]]:
    """Импорты верхнего уровня модуля (и в if, try): имя → ("module", модуль core.*, "") | ("copy", модуль-источник,
    имя в нём) | ("external", "", "")."""
    if dotted not in _bindings:
        found: dict[str, tuple[str, str, str]] = {}
        stack = list(ast.parse(module_file(dotted).read_text(encoding="utf-8")).body)
        while stack:
            node = stack.pop()
            if isinstance(node, (ast.If, ast.Try, ast.ExceptHandler)):
                stack.extend(ast.iter_child_nodes(node))
            elif isinstance(node, ast.ImportFrom) and not node.level:
                core = (node.module or "").split(".")[0] == "core"
                for a in node.names:
                    if core and module_file(f"{node.module}.{a.name}"):
                        found[a.asname or a.name] = ("module", f"{node.module}.{a.name}", "")
                    else:
                        found[a.asname or a.name] = ("copy", node.module, a.name) if core else ("external", "", "")
            elif isinstance(node, ast.Import):
                for a in node.names:
                    core = a.asname and a.name.startswith("core.") and module_file(a.name)
                    found[a.asname or a.name.split(".")[0]] = ("module", a.name, "") if core else ("external", "", "")
        _bindings[dotted] = found
    return _bindings[dotted]


def through(check: Check, node: ast.AST) -> str | None:
    """m_alias.x, где x — модуль core.*, импортированный в m: этот модуль; иначе None."""
    if isinstance(node, ast.Attribute):
        outer = check.module_of(node.value)
        kind, target, _ = bindings(outer).get(node.attr, ("", "", "")) if outer else ("", "", "")
        if kind == "module":
            return target
    return None


class Readers(Check):
    """Обход одного файла приложения: чтения в момент вызова — в общий указатель."""

    def __init__(self, rel: str, report: dict, dotted: str, index: dict, dynamic: dict):
        super().__init__(rel, report)
        self.dotted, self.index, self.dynamic = dotted, index, dynamic

    def call_time(self) -> bool:
        scope = self.scope
        while scope is not None:
            if isinstance(scope.node, FUNCS):
                return True
            scope = scope.parent
        return False

    def is_global(self, name: str) -> bool:
        """Голое имя здесь — имя модуля: не параметр, не местное, не псевдоним из импорта в функции."""
        scope, first = self.scope, True
        while scope.parent is not None:
            if isinstance(scope.node, ast.ClassDef) and not first:
                scope = scope.parent
                continue
            if name in scope.globals:
                return True
            if name in scope.local or name in scope.aliases:
                return False
            scope, first = scope.parent, False
        return True

    def function(self) -> str:
        """Функция или класс верхнего уровня, внутри которых идёт чтение."""
        scope, name = self.scope, "?"
        while scope.parent is not None:
            name = getattr(scope.node, "name", name)
            scope = scope.parent
        return name

    def read(self, module: str, name: str, kind: str, node: ast.AST) -> None:
        self.index[(module, name)].append(Read(self.dotted, self.function(), kind, f"{self.rel}:{node.lineno}"))

    def visit_Name(self, node: ast.Name) -> None:
        if isinstance(node.ctx, ast.Load) and self.call_time() and self.is_global(node.id):
            self.read(self.dotted, node.id, "bare", node)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        if isinstance(node.ctx, ast.Load) and self.call_time():
            module = self.module_of(node.value) or through(self, node.value)
            if module:
                self.read(module, node.attr, "alias", node)
        super().visit_Attribute(node)

    def visit_Call(self, node: ast.Call) -> None:
        if isinstance(node.func, ast.Name) and node.func.id == "getattr" and len(node.args) >= 2 and self.call_time():
            module = self.module_of(node.args[0]) or through(self, node.args[0])
            name = node.args[1]
            if module and isinstance(name, ast.Constant) and isinstance(name.value, str):
                self.read(module, name.value, "getattr", node)
            elif module:
                self.dynamic[module].append(f"{self.rel}:{node.lineno}")
        self.generic_visit(node)

    def from_name(self, node: ast.ImportFrom, name: str) -> None:
        super().from_name(node, name)
        if self.call_time():
            self.read(node.module, name, "import", node)


def build(paths: list[Path]) -> tuple[dict, dict]:
    """Указатель чтений (модуль, имя) → [Read] и динамические чтения: модуль → [место]."""
    index, dynamic = defaultdict(list), defaultdict(list)
    report = {"aliases": 0, "uses": 0, "chains": 0, "from_imports": 0, "unknown": [], "unsupported": [], "rebound": []}
    for path in paths:
        parts = list(path.relative_to(ROOT).with_suffix("").parts)
        dotted = ".".join(parts[:-1] if parts[-1] == "__init__" else parts)
        tree = ast.parse(path.read_text(encoding="utf-8"))
        Readers(path.relative_to(ROOT).as_posix(), report, dotted, index, dynamic).visit(tree)
    return index, dynamic


def copy_chain(module: str, name: str) -> list[tuple[str, str]]:
    """Откуда имя модуля, если оно копия: [(H, имя в H), …] по from H import … наверху; своё имя — пусто."""
    chain, at, current = [], module, name
    while True:
        kind, source, original = bindings(at).get(current, ("", "", ""))
        if kind != "copy" or not module_file(source) or any(h == source for h, _ in chain) or source == module:
            return chain
        chain.append((source, original))
        at, current = source, original


def home_readers(index: dict, module: str, name: str) -> set[str]:
    """Функции самого модуля, которые читают своё имя голым при вызове."""
    return {r.function for r in index.get((module, name), []) if r.module == module and r.kind == "bare"}


def reaches(index: dict, module: str, home: str, function: str) -> bool:
    """Свой код module зовёт function при вызове: свою копию голым именем или home.function через псевдоним."""
    return any(r.module == module for r in index.get((module, function), []) + index.get((home, function), []))
