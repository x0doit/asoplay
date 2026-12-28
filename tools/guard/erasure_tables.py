"""
Сторож стирания: у каждой таблицы aviev_* и у каждого её столбца человека есть ровно одно решение
(core/functions/erasure_rules.py) — стереть, оставить без автора или не трогать.

Автор: Чепела Даниэль Максимович.

Человек — столбцы uid, *_uid, *user_id, *_by и *_id ролей людей (ROLES: author, owner, viewer, reporter, reviewer,
member, peer, friend, account, person, moderator, admin, editor, creator, sender, recipient, follower, subscriber,
actor — и с приставкой, как last_editor_id). Таблица без таких столбцов — решение (таблица, None) в UNTOUCHED, тоже с
причиной: новая таблица без решения красная, даже если её столбец назван вне шаблона. Схема — все core/migrations/*.sql
по порядку, и в тексте, и внутри строк вида SET @q := IF(…, 'ALTER TABLE …', 'DO 0'): CREATE TABLE (и … LIKE),
ALTER TABLE с действиями через запятую — ADD (IF NOT EXISTS, в скобках, PRIMARY KEY), MODIFY, CHANGE, RENAME COLUMN,
DROP, RENAME TO, — RENAME TABLE и DROP TABLE. Красный: таблица или столбец человека без решения, решение в двух
списках, решение без таблицы или столбца, без причины, (таблица, None) у таблицы с людьми, столбец «без автора»,
который не допускает NULL (NOT NULL или PRIMARY KEY), таблица, чьих столбцов не видно (CREATE … SELECT).

    python -B tools/guard/erasure_tables.py
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))  # сторожа запускаются из корня как скрипты
from core.functions import erasure_rules  # noqa: E402

ROLES = ("author|owner|viewer|reporter|reviewer|member|peer|friend|account|person|moderator|admin|editor|creator|"
         "sender|recipient|follower|subscriber|actor")
PERSON = re.compile(rf"^(uid|\w+_uid|\w*user_id|\w+_by|\w*({ROLES})_id)$", re.I)
_KEYS = {"PRIMARY", "KEY", "UNIQUE", "INDEX", "CONSTRAINT", "FULLTEXT", "FOREIGN", "SPATIAL", "CHECK"}
_LITERAL = re.compile(r"'((?:[^'\\]|\\.|'')*)'")
_STMT = re.compile(r"\s*(CREATE|ALTER|RENAME|DROP)\s+TABLE\b", re.I)
_NAME = r"`?(\w+)`?"
_HEAD = r"\s+(?:COLUMN\s+)?(?:IF\s+(?:NOT\s+)?EXISTS\s+)?"
Tables = dict[str, dict[str, bool]]   # таблица → столбец → допускает ли NULL


def _split(text: str) -> list[str]:
    """Части через запятую верхнего уровня (запятые внутри скобок — не делят)."""
    parts, depth, start = [], 0, 0
    for i, ch in enumerate(text):
        depth += (ch == "(") - (ch == ")")
        if ch == "," and depth == 0:
            parts.append(text[start:i])
            start = i + 1
    return [p.strip() for p in parts + [text[start:]] if p.strip()]


def _paren(text: str) -> tuple[str, str]:
    """Содержимое первых скобок text (с вложенными) и то, что после них."""
    depth = 0
    for i, ch in enumerate(text):
        depth += (ch == "(") - (ch == ")")
        if depth == 0:
            return text[1:i], text[i + 1:]
    return text[1:], ""


def statements(sql: str) -> list[str]:
    """CREATE, ALTER, RENAME и DROP TABLE миграции по порядку — и обычные, и записанные внутри строк. Строки в них
    заменены на '': запятые и слова в строках разбору не мешают."""
    literals: list[str] = []

    def keep(found: re.Match) -> str:
        literals.append(found.group(1).replace("''", "'"))
        return f"'\0{len(literals) - 1}'"

    out = []
    sql = re.sub(r"/\*.*?\*/|--[^\n]*", "", sql, flags=re.S)
    for stmt in _LITERAL.sub(keep, sql).split(";"):
        if _STMT.match(stmt):
            out.append(re.sub(r"'\0\d+'", "''", stmt).strip())
        else:
            out += [_LITERAL.sub("''", lit).strip() for i in re.findall(r"'\0(\d+)'", stmt)
                    if _STMT.match(lit := literals[int(i)])]
    return out


def _column(spec: str) -> tuple[str, bool] | None:
    """Определение столбца → (имя, допускает NULL); ключ или ограничение — None."""
    found = re.match(r"\s*" + _NAME + r"\s+(.*)$", spec, re.S)
    if not found or found.group(1).upper() in _KEYS:
        return None
    return found.group(1), not re.search(r"\bNOT\s+NULL\b|\bPRIMARY\s+KEY\b", found.group(2), re.I)


def _define(cols: dict[str, bool], specs: list[str]) -> None:
    """Столбцы и PRIMARY KEY (…) из списка определений: столбцы первичного ключа NULL не допускают."""
    for spec in specs:
        if col := _column(spec):
            cols[col[0]] = col[1]
        elif key := re.match(r"(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*(?:\w+\s+)?(\(.*\))", spec, re.S | re.I):
            for part in _split(_paren(key.group(1))[0]):
                if name := re.match(_NAME, part):
                    cols[name.group(1)] = False


def _create(tables: Tables, unseen: list[str], where: str, name: str, rest: str) -> None:
    """Одно CREATE TABLE: столбцы из скобок или образца (LIKE); если таблица уже есть — ничего (IF NOT EXISTS)."""
    if like := re.match(r"\(?\s*LIKE\s+" + _NAME, rest, re.I):
        tables.setdefault(name, dict(tables.get(like.group(1), {})))
    elif rest.startswith("(") and not re.search(r"\bSELECT\b", _paren(rest)[1], re.I):
        cols: dict[str, bool] = {}
        _define(cols, _split(_paren(rest)[0]))
        tables.setdefault(name, cols)
    else:
        unseen.append(f"{where}: {name} — столбцов не видно (CREATE … SELECT)")


def _alter(tables: Tables, name: str, actions: str) -> None:
    """Одно ALTER TABLE: действия через запятую."""
    cols = tables.setdefault(name, {})
    for action in _split(actions):
        if m := re.match(r"ADD" + _HEAD + r"\((.*)\)\s*$", action, re.S | re.I):
            _define(cols, _split(m.group(1)))
        elif m := re.match(r"(?:ADD|MODIFY)" + _HEAD + r"(.*)$", action, re.S | re.I):
            _define(cols, [m.group(1)])
        elif m := re.match(r"CHANGE" + _HEAD + _NAME + r"\s+(.*)$", action, re.S | re.I):
            if col := _column(m.group(2)):
                cols.pop(m.group(1), None)
                cols[col[0]] = col[1]
        elif m := re.match(r"RENAME\s+COLUMN\s+" + _NAME + r"\s+TO\s+" + _NAME, action, re.I):
            cols[m.group(2)] = cols.pop(m.group(1), True)
        elif m := re.match(r"DROP" + _HEAD + _NAME + r"\s*$", action, re.I):
            if m.group(1).upper() not in _KEYS:
                cols.pop(m.group(1), None)
        elif m := re.match(r"RENAME\s+(?:TO\s+|AS\s+)?" + _NAME + r"\s*$", action, re.I):
            tables[m.group(1)] = tables.pop(name)


def schema(root: Path = ROOT) -> tuple[Tables, list[str]]:
    """Таблицы → столбцы после всех миграций по порядку и что разобрать не вышло."""
    tables: Tables = {}
    unseen: list[str] = []
    for path in sorted((root / "core" / "migrations").glob("*.sql")):
        for stmt in statements(path.read_text(encoding="utf-8")):
            if m := re.match(r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?" + _NAME + r"\s*(.*)$", stmt, re.S | re.I):
                _create(tables, unseen, path.name, m.group(1), m.group(2).strip())
            elif m := re.match(r"ALTER\s+TABLE\s+" + _NAME + r"\s+(.*)$", stmt, re.S | re.I):
                _alter(tables, m.group(1), m.group(2))
            elif m := re.match(r"RENAME\s+TABLE\s+(.*)$", stmt, re.S | re.I):
                for pair in _split(m.group(1)):
                    if names := re.match(_NAME + r"\s+TO\s+" + _NAME + r"\s*$", pair, re.I):
                        tables[names.group(2)] = tables.pop(names.group(1), {})
            elif m := re.match(r"DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(.*)$", stmt, re.S | re.I):
                for name in _split(m.group(1)):
                    tables.pop(name.strip("` "), None)
    return tables, unseen


def problems(tables: Tables, lists: dict[str, dict]) -> list[str]:
    """Что не так с решениями при этой схеме."""
    out = []
    ours = {t: cols for t, cols in tables.items() if t.startswith("aviev_")}
    decided = {key for decisions in lists.values() for key in decisions}
    for table, cols in sorted(ours.items()):
        if not any(key[0] == table for key in decided):
            out.append(f"нет решения: таблица {table} — стереть, оставить без автора или не трогать?")
        for column in sorted(c for c in cols if PERSON.match(c)):
            where = [name for name, decisions in lists.items() if (table, column) in decisions]
            if not where:
                out.append(f"нет решения: {table}.{column} — стереть, оставить без автора или не трогать?")
            elif len(where) > 1:
                out.append(f"в двух списках ({', '.join(where)}): {table}.{column}")
    for name, decisions in lists.items():
        for (table, column), why in decisions.items():
            if table not in ours:
                out.append(f"{name}: {table} — такой таблицы в миграциях нет")
            elif column is None and any(PERSON.match(c) for c in ours[table]):
                out.append(f"{name}: {table} — в таблице есть люди: решение по каждому их столбцу, не по таблице")
            elif column is not None and column not in ours[table]:
                out.append(f"{name}: {table}.{column} — такого столбца в миграциях нет")
            if not str(why).strip():
                out.append(f"{name}: {table}.{column} — без причины")
    for table, column in lists.get("WITHOUT_AUTHOR", {}):
        if ours.get(table, {}).get(column) is False:
            out.append(f"WITHOUT_AUTHOR: {table}.{column} — не допускает NULL: без автора его не оставить")
    return out


def main() -> int:
    """Сверить решения стирания с миграциями; выход 1 — если что-то не так."""
    lists = {"ERASE": erasure_rules.ERASE, "WITHOUT_AUTHOR": erasure_rules.WITHOUT_AUTHOR,
             "UNTOUCHED": erasure_rules.UNTOUCHED}
    tables, unseen = schema()
    out = unseen + problems(tables, lists)
    for line in out:
        print(line)
    people = sum(1 for t, cols in tables.items() if t.startswith("aviev_") for c in cols if PERSON.match(c))
    print(f"erasure_tables: {sum(t.startswith('aviev_') for t in tables)} tables, {people} columns of people, "
          f"{len(out)} problems")
    return 1 if out else 0


if __name__ == "__main__":
    raise SystemExit(main())
