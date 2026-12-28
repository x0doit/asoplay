"""
Сторож: адрес в заголовках Origin и Referer — только из настроек и общих функций, не строкой в коде. Подстановка чужой
страницы (ru.yummyani.me у CVH и Alloha) убрана по решению 01.12 (куратор 15.12) и не должна вернуться.

Автор: Чепела Даниэль Максимович.

По всему core, кроме проверок (core/tests: там адреса — данные случаев). Значение заголовка — у ключа Origin или
Referer в любом регистре: в словаре, в записи по ключу (headers["Origin"] = …), в именованном аргументе (referer=…) и в
значении такого параметра по умолчанию. Красное — «://» в строке внутри значения: сама строка, f-строка, или имя,
которому в той же функции или в модуле присвоено такое значение (по цепочке имён). Имена из импорта (SITE_URL из
настроек) и вызовы общих функций — не строка в коде.

    python -B tools/guard/header_urls.py [--root <копия дерева>]
"""
from __future__ import annotations

import ast
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # только для инструмента: соседний closed.py
from closed import closed  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
KEYS = {"origin", "referer"}
SKIP = {"tests", "__pycache__", "vendor"}


def _named(node: ast.AST) -> bool:
    """Ключ заголовка: строка «Origin» или «Referer» в любом регистре."""
    return isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value.lower() in KEYS


def _assigned(scope: ast.AST) -> dict[str, list[ast.AST]]:
    """Имя → присвоенные значения в этой области: в модуле или в функции, без вложенных функций и классов."""
    out: dict[str, list[ast.AST]] = {}
    todo = list(ast.iter_child_nodes(scope))
    while todo:
        node = todo.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            continue
        if isinstance(node, ast.Assign):
            for target in node.targets:
                for name in ast.walk(target):
                    if isinstance(name, ast.Name):
                        out.setdefault(name.id, []).append(node.value)
        elif isinstance(node, (ast.AnnAssign, ast.NamedExpr)) and node.value is not None \
                and isinstance(node.target, ast.Name):
            out.setdefault(node.target.id, []).append(node.value)
        todo.extend(ast.iter_child_nodes(node))
    return out


def _address(value: ast.AST, scopes: list[dict[str, list[ast.AST]]], seen: set[int]) -> str | None:
    """Первая строка с «://» внутри значения или в значениях его имён (по цепочке); None — такой нет."""
    if id(value) in seen:
        return None
    seen.add(id(value))
    for node in ast.walk(value):
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and "://" in node.value:
            return node.value
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
            for scope in scopes:
                for assigned in scope.get(node.id, []):
                    found = _address(assigned, scopes, seen)
                    if found:
                        return f"{node.id} = {found}"
    return None


def _header_values(tree: ast.Module):
    """(узел значения, ключ, строка, области имён) — каждое значение Origin/Referer в модуле."""
    module = _assigned(tree)

    def walk(node: ast.AST, scopes: list[dict[str, list[ast.AST]]]):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            inner = [_assigned(node)] + scopes
            args = node.args
            pairs = list(zip(args.args[len(args.args) - len(args.defaults):], args.defaults))
            pairs += [(arg, default) for arg, default in zip(args.kwonlyargs, args.kw_defaults) if default is not None]
            for arg, default in pairs:
                if arg.arg.lower() in KEYS:
                    yield default, arg.arg, default.lineno, scopes
            for child in ast.iter_child_nodes(node):
                yield from walk(child, inner)
            return
        if isinstance(node, ast.Dict):
            for key, value in zip(node.keys, node.values):
                if key is not None and _named(key):
                    yield value, key.value, value.lineno, scopes
        elif isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Subscript) and _named(target.slice):
                    yield node.value, target.slice.value, node.lineno, scopes
        elif isinstance(node, ast.Call):
            for keyword in node.keywords:
                if keyword.arg and keyword.arg.lower() in KEYS:
                    yield keyword.value, keyword.arg, keyword.value.lineno, scopes
        for child in ast.iter_child_nodes(node):
            yield from walk(child, scopes)

    yield from walk(tree, [module])


def main(argv: list[str]) -> int:
    root = Path(argv[argv.index("--root") + 1]).resolve() if "--root" in argv else ROOT
    files = sorted(p for p in (root / "core").rglob("*.py")
                   if not SKIP & set(p.relative_to(root).parts) and not closed(p.relative_to(root)))
    if not files:  # не тихий ноль: нет файлов — не «чисто»
        print(f"header_urls: no core/*.py under {root}")
        return 1
    values, bad = 0, []
    for path in files:
        tree = ast.parse(path.read_text(encoding="utf-8"), str(path))
        for value, key, line, scopes in _header_values(tree):
            values += 1
            found = _address(value, scopes, set())
            if found:
                bad.append(f"{path.relative_to(root).as_posix()}:{line}: {key} — адрес строкой в коде: {found[:90]}")
    print("\n".join(bad))
    print(f"header_urls: {len(files)} files, {values} Origin/Referer values, {len(bad)} with an address in code")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
