"""
Сторож dead_patches, часть: подмены в core/tests — какой модуль и какое имя (вход — tools/guard/dead_patches.py).

Автор: Чепела Даниэль Максимович.

Подмена — patch.object(X, "имя"), mock.patch.object, patch.multiple(X, имя=…), patch("core.x.имя") (модуль —
самый длинный префикс с файлом) и запись X.имя = … — в with, переменной, декораторе. X — псевдоним модуля core.*,
цепочка через пакет или модуль, импортированный в модуль (player.config → core.config.config). Циклы for и
comprehension по литеральному кортежу, списку, имени с таким литералом (в функции или наверху файла) и по .items()
литерального словаря разворачиваются. Пропуск — с причиной: patch.dict, create=True, внешний модуль, не модуль.
"""
from __future__ import annotations

import ast
import itertools
from pathlib import Path
from typing import NamedTuple

from alias_attrs_check import Check
from alias_attrs_names import ROOT, module_file
from dead_patches_readers import bindings, through

MOCK_KW = {"spec", "spec_set", "create", "autospec", "new_callable"}
LITERALS = (ast.Tuple, ast.List, ast.Dict)


class Patch(NamedTuple):
    """Подмена: модуль, имя, вид (object, multiple, string, write), место; skip — причина пропуска."""
    module: str
    name: str
    kind: str
    at: str
    skip: str = ""


def literals(body: list[ast.stmt]) -> dict[str, ast.AST | None]:
    """Имя = литерал (кортеж, список, словарь) в теле — без вложенных функций; дважды присвоенное — None."""
    found: dict[str, ast.AST | None] = {}
    stack = list(body)
    while stack:
        node = stack.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            continue
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            name = node.targets[0].id
            found[name] = None if name in found else (node.value if isinstance(node.value, LITERALS) else None)
        stack.extend(ast.iter_child_nodes(node))
    return found


def is_patch(node: ast.AST) -> bool:
    """patch или mock.patch — из unittest.mock."""
    return (isinstance(node, ast.Name) and node.id == "patch") or (
        isinstance(node, ast.Attribute) and node.attr == "patch" and isinstance(node.value, (ast.Name, ast.Attribute)))


def unpack(target: ast.AST, item: ast.AST) -> dict[str, ast.AST] | None:
    """Связать цель цикла с элементом: имя или кортеж имён той же длины; иначе None."""
    if isinstance(target, ast.Name):
        return {target.id: item}
    if isinstance(target, ast.Tuple) and isinstance(item, ast.Tuple) and len(target.elts) == len(item.elts):
        env: dict[str, ast.AST] = {}
        for t, i in zip(target.elts, item.elts):
            part = unpack(t, i)
            if part is None:
                return None
            env.update(part)
        return env
    return None


class Patches(Check):
    """Обход одного файла проверок: подмены — в общий список."""

    def __init__(self, rel: str, report: dict, out: list, tree: ast.Module):
        super().__init__(rel, report)
        self.out, self.loops, self.funcs = out, [], [literals(tree.body)]

    def literal(self, node: ast.AST) -> list[ast.AST] | None:
        """Элементы литерала, по которому идёт цикл: кортеж, список, имя с таким литералом, словарь.items()."""
        if isinstance(node, ast.Name):
            node = next((f[node.id] for f in reversed(self.funcs) if node.id in f), None)
        if isinstance(node, (ast.Tuple, ast.List)):
            return list(node.elts)
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "items"
                and not node.args and isinstance(node.func.value, ast.Name)):
            found = next((f[node.func.value.id] for f in reversed(self.funcs) if node.func.value.id in f), None)
            if isinstance(found, ast.Dict) and all(k is not None for k in found.keys):
                return [ast.Tuple(elts=[k, v], ctx=ast.Load()) for k, v in zip(found.keys, found.values)]
        return None

    def bind(self, target: ast.AST, iterable: ast.AST) -> tuple[set[str], list[dict] | None]:
        names = {n.id for n in ast.walk(target) if isinstance(n, ast.Name)}
        items = self.literal(iterable)
        envs = [unpack(target, item) for item in items] if items is not None else None
        return names, None if envs is None or any(e is None for e in envs) else envs

    def visit_For(self, node: ast.For) -> None:
        self.visit(node.iter)
        self.loops.append(self.bind(node.target, node.iter))
        for part in node.body + node.orelse:
            self.visit(part)
        self.loops.pop()

    visit_AsyncFor = visit_For

    def visit_comprehension_scope(self, node) -> None:
        for gen in node.generators:
            self.loops.append(self.bind(gen.target, gen.iter))
        super().visit_comprehension_scope(node)
        del self.loops[len(self.loops) - len(node.generators):]

    visit_ListComp = visit_SetComp = visit_DictComp = visit_GeneratorExp = visit_comprehension_scope

    def visit_function(self, node) -> None:
        self.funcs.append({} if isinstance(node, ast.Lambda) else literals(node.body))
        super().visit_function(node)
        self.funcs.pop()

    visit_FunctionDef = visit_AsyncFunctionDef = visit_Lambda = visit_function

    def target(self, expr: ast.AST) -> tuple[str, str]:
        """Модуль, который значит выражение, или причина пропуска."""
        module = self.module_of(expr) or through(self, expr)
        if module:
            return module, ""
        if isinstance(expr, ast.Attribute) and self.module_of(expr.value):
            external = bindings(self.module_of(expr.value)).get(expr.attr, ("",))[0] == "external"
            return "", "внешний модуль" if external else "не модуль"
        return "", "не модуль"

    def expand(self, target: ast.AST, names: list[ast.AST], kind: str, at: str) -> None:
        """Подмены вызова — по каждому сочетанию элементов циклов, которые он использует."""
        used = {n.id for part in [target, *names] for n in ast.walk(part) if isinstance(n, ast.Name)}
        loops = [envs for bound, envs in self.loops if bound & used]
        if any(envs is None for envs in loops):
            return self.out.append(Patch("", "", kind, at, "цикл не разобран"))
        for combo in itertools.product(*loops) if loops else [()]:
            env = {k: v for part in combo for k, v in part.items()}
            module, skip = self.target(env.get(target.id, target) if isinstance(target, ast.Name) else target)
            for name in names:
                name = env.get(name.id, name) if isinstance(name, ast.Name) else name
                if skip or not (isinstance(name, ast.Constant) and isinstance(name.value, str)):
                    self.out.append(Patch("", "", kind, at, skip or "имя не строкой"))
                else:
                    self.out.append(Patch(module, name.value, kind, at))

    def string(self, node: ast.Call, at: str) -> None:
        """patch("core.x.имя"): модуль — самый длинный префикс с файлом, после него — ровно одно имя."""
        value = node.args[0].value if node.args and isinstance(node.args[0], ast.Constant) else None
        parts = value.split(".") if isinstance(value, str) else []
        for i in range(len(parts) - 1, 0, -1):
            if parts[0] == "core" and module_file(".".join(parts[:i])):
                rest = parts[i:]
                return self.out.append(Patch(".".join(parts[:i]), rest[0], "string", at) if len(rest) == 1
                                       else Patch("", "", "string", at, "не модуль"))
        self.out.append(Patch("", "", "string", at, "внешний модуль" if parts else "имя не строкой"))

    def kind(self, func: ast.AST) -> str | None:
        """object, multiple, dict или string (patch("…")) — если это patch из unittest.mock; иначе None."""
        if isinstance(func, ast.Attribute) and func.attr in ("object", "multiple", "dict") and is_patch(func.value):
            return func.attr
        return "string" if is_patch(func) else None

    def visit_Call(self, node: ast.Call) -> None:
        kind, at = self.kind(node.func), f"{self.rel}:{node.lineno}"
        named = {k.arg: k.value for k in node.keywords if k.arg}
        if kind == "dict":
            self.out.append(Patch("", "", kind, at, "patch.dict"))
        elif kind and isinstance(named.get("create"), ast.Constant) and named["create"].value:
            self.out.append(Patch("", "", kind, at, "create=True"))
        elif kind == "string":
            self.string(node, at)
        elif kind in ("object", "multiple"):
            if kind == "object":
                names = node.args[1:2] or [named[k] for k in ("attribute",) if k in named]
            else:
                names = [ast.Constant(k) for k in named if k not in MOCK_KW]
            if node.args and names:
                self.expand(node.args[0], names, kind, at)
            else:
                self.out.append(Patch("", "", kind, at, "нет модуля или имени"))
        self.generic_visit(node)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        if isinstance(node.ctx, ast.Store):
            module = self.module_of(node.value) or through(self, node.value)
            if module:
                self.out.append(Patch(module, node.attr, "write", f"{self.rel}:{node.lineno}"))
        super().visit_Attribute(node)


def collect(paths: list[Path]) -> list[Patch]:
    """Все подмены в файлах проверок."""
    out: list[Patch] = []
    report = {"aliases": 0, "uses": 0, "chains": 0, "from_imports": 0, "unknown": [], "unsupported": [], "rebound": []}
    for path in paths:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        Patches(path.relative_to(ROOT).as_posix(), report, out, tree).visit(tree)
    return out
