"""
Сторож attrs, часть: обход одного файла — области видимости, псевдонимы модулей, обращения и from-импорты
(вход — tools/guard/alias_attrs.py).

Автор: Чепела Даниэль Максимович.

Области как в Python: функция и lambda (параметры — свои), класс (его тело методам не видно), comprehension (первый
источник — во внешней области); декораторы, значения по умолчанию, аннотации и keywords класса — во внешней. Своё
имя в области — пропуск, global ведёт к модулю.
"""
from __future__ import annotations

import ast

from alias_attrs_names import module_file, names_of

SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef, ast.ListComp, ast.SetComp, ast.DictComp,
          ast.GeneratorExp)


class Scope:
    """Область видимости: псевдонимы модулей, прочие связанные имена, global; у класса — без видимости в методах."""

    def __init__(self, node: ast.AST, parent: "Scope | None"):
        self.node, self.parent, self.aliases, self.local, self.globals = node, parent, {}, set(), set()

    def lookup(self, name: str) -> str | None:
        """Модуль, который значит name здесь, или None (своё имя или не модуль)."""
        scope, first = self, True
        while scope is not None:
            if isinstance(scope.node, ast.ClassDef) and not first:
                scope = scope.parent  # тело класса методам не видно
                continue
            if name in scope.globals:
                while scope.parent is not None:
                    scope = scope.parent
            if name in scope.local:
                return None
            if name in scope.aliases:
                return scope.aliases[name]
            scope, first = scope.parent, False
        return None


class Check(ast.NodeVisitor):
    """Обход одного файла: области, псевдонимы, обращения, from-импорты имён."""

    def __init__(self, rel: str, report: dict):
        self.rel, self.report, self.scope = rel, report, None

    def problem(self, kind: str, node: ast.AST, text: str) -> None:
        self.report[kind].append(f"{self.rel}:{getattr(node, 'lineno', 0)} {text}")

    def collect(self, scope: Scope, nodes: list[ast.AST]) -> None:
        """Связывания области — без заходов во вложенные области (их имена — связывания этой)."""
        stack = list(nodes)
        while stack:
            node = stack.pop()
            if isinstance(node, SCOPES) and not isinstance(node, (ast.Lambda, ast.ListComp, ast.SetComp, ast.DictComp,
                                                                     ast.GeneratorExp)):
                scope.local.add(node.name)
                stack.extend(node.decorator_list)
                continue
            if isinstance(node, (ast.Lambda, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
                continue
            if isinstance(node, ast.Global):
                scope.globals |= set(node.names)
            elif isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
                scope.local.add(node.id)
            elif isinstance(node, ast.ExceptHandler) and node.name:
                scope.local.add(node.name)
            elif isinstance(node, (ast.MatchAs, ast.MatchStar)) and node.name:
                scope.local.add(node.name)
            elif isinstance(node, ast.Import):
                for a in node.names:
                    if a.name.split(".")[0] == "core" and not a.asname:
                        self.problem("unsupported", node, f"не поддерживается: import {a.name} без as")
                    elif a.name.startswith("core.") and module_file(a.name):
                        self.alias(scope, a.asname, a.name, node)
                    elif a.name.startswith("core."):
                        self.problem("unknown", node, f"import {a.name} as {a.asname} — нет модуля {a.name}")
                        scope.local.add(a.asname)
                    else:
                        scope.local.add((a.asname or a.name).split(".")[0])
            elif isinstance(node, ast.ImportFrom):
                if node.level:
                    self.problem("unsupported", node, "не поддерживается: относительный импорт")
                in_core = not node.level and (node.module or "").split(".")[0] == "core"
                for a in node.names:
                    if a.name == "*":
                        if (node.module or "").split(".")[0] == "core":
                            self.problem("unsupported", node, f"не поддерживается: from {node.module} import *")
                        continue
                    dotted = f"{node.module}.{a.name}"
                    if in_core and module_file(dotted):
                        self.alias(scope, a.asname or a.name, dotted, node)
                        continue
                    if in_core:
                        self.from_name(node, a.name)
                    scope.local.add(a.asname or a.name)
            stack.extend(ast.iter_child_nodes(node))
        scope.local -= scope.globals
        for name in scope.local & set(scope.aliases):
            self.problem("rebound", scope.node, f"псевдоним {name} ({scope.aliases[name]}) переприсвоен")
            scope.aliases.pop(name)

    def alias(self, scope: Scope, name: str, dotted: str, node: ast.AST) -> None:
        if scope.aliases.get(name, dotted) != dotted:
            self.problem("rebound", node, f"псевдоним {name} — два модуля: {scope.aliases[name]} и {dotted}")
        scope.aliases[name] = dotted
        self.report["aliases"] += 1
        if "__getattr__" in names_of(dotted):
            self.problem("unsupported", node, f"не поддерживается: {dotted} с __getattr__")

    def from_name(self, node: ast.ImportFrom, name: str) -> None:
        """from core.x import имя, где имя — не подмодуль: модуль core.x есть, имя — среди его имён."""
        self.report["from_imports"] += 1
        if module_file(node.module) is None:
            self.problem("unknown", node, f"from {node.module} import {name} — нет модуля {node.module}")
        elif "__getattr__" in names_of(node.module):
            self.problem("unsupported", node, f"не поддерживается: {node.module} с __getattr__")
        elif name not in names_of(node.module):
            self.problem("unknown", node, f"from {node.module} import {name} — нет имени {name} в {node.module}")

    def enter(self, node: ast.AST, nodes: list[ast.AST]) -> None:
        self.scope = Scope(node, self.scope)
        self.collect(self.scope, nodes)

    def visit_Module(self, node: ast.Module) -> None:
        self.enter(node, list(node.body))
        self.generic_visit(node)

    def visit_function(self, node) -> None:
        args = node.args  # декораторы, значения по умолчанию и аннотации считаются во внешней области
        outer_parts = list(getattr(node, "decorator_list", [])) + args.defaults + [d for d in args.kw_defaults if d]
        outer_parts += [a.annotation for a in args.posonlyargs + args.args + args.kwonlyargs + [args.vararg, args.kwarg]
                        if a is not None and a.annotation is not None]
        if getattr(node, "returns", None) is not None:
            outer_parts.append(node.returns)
        for part in outer_parts:
            self.visit(part)
        outer = self.scope
        self.enter(node, list(node.body) if not isinstance(node, ast.Lambda) else [node.body])
        for a in args.posonlyargs + args.args + args.kwonlyargs + [args.vararg, args.kwarg]:
            if a is not None:
                self.scope.local.add(a.arg)
                self.scope.aliases.pop(a.arg, None)
        for child in (node.body if not isinstance(node, ast.Lambda) else [node.body]):
            self.visit(child)
        self.scope = outer

    visit_FunctionDef = visit_AsyncFunctionDef = visit_Lambda = visit_function

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        for part in node.decorator_list + node.bases + [k.value for k in node.keywords]:
            self.visit(part)
        outer = self.scope
        self.enter(node, list(node.body))
        for child in node.body:
            self.visit(child)
        self.scope = outer

    def visit_comprehension_scope(self, node) -> None:
        self.visit(node.generators[0].iter)  # первый источник считается во внешней области
        outer = self.scope
        self.scope = Scope(node, outer)
        for gen in node.generators:
            self.scope.local |= {n.id for n in ast.walk(gen.target) if isinstance(n, ast.Name)}
        for i, gen in enumerate(node.generators):
            for part in [gen.target] + ([gen.iter] if i else []) + gen.ifs:
                self.visit(part)
        for part in [node.key, node.value] if isinstance(node, ast.DictComp) else [node.elt]:
            self.visit(part)
        self.scope = outer

    visit_ListComp = visit_SetComp = visit_DictComp = visit_GeneratorExp = visit_comprehension_scope

    def module_of(self, node: ast.AST) -> str | None:
        """Какой модуль значит выражение: псевдоним или псевдоним.подмодуль…; иначе None."""
        if isinstance(node, ast.Name):
            return self.scope.lookup(node.id)
        if isinstance(node, ast.Attribute):
            outer = self.module_of(node.value)
            if outer and module_file(f"{outer}.{node.attr}"):
                return f"{outer}.{node.attr}"
        return None

    def visit_Attribute(self, node: ast.Attribute) -> None:
        dotted = self.module_of(node.value)
        if dotted and not (node.attr.startswith("__") and node.attr.endswith("__")):
            self.report["uses"] += 1
            self.report["chains"] += isinstance(node.value, ast.Attribute)
            if node.attr not in names_of(dotted):
                self.problem("unknown", node, f"{ast.unparse(node)} — нет имени {node.attr} в {dotted}")
        self.generic_visit(node)
