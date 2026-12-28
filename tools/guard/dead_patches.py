"""
Сторож: каждая подмена в core/tests — patch.object, patch.multiple, patch("core.…"), запись псевдоним.имя = … — бьёт
по имени, которое через этот модуль кто-то читает в момент вызова; статически, по AST, без импорта.

Автор: Чепела Даниэль Максимович.

Читатели — только код приложения, core/ без core/tests (dead_patches_readers.py); подмены и их цели —
dead_patches_targets.py. Красный: мёртвая подмена — через модуль это имя при вызове не читает никто (чтение на верхнем
уровне снимается при импорте и подмену не видит, как и from m import имя наверху), и подмена имени, которого в
модуле нет. Списком, не красным: полуживая — имя в модуле копия из H (from H import имя), а функция H, до которой
доходит свой код модуля, читает своё имя, и подмена её не касается; «не уверен» — мёртвая по сторожу, но модуль при
вызове читают getattr с переменной. Пропуски — счётчиком с причинами.

    python -B tools/guard/dead_patches.py
"""
from __future__ import annotations

import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # только для инструмента: соседние части сторожа
from alias_attrs_names import ROOT, names_of  # noqa: E402
from dead_patches_readers import build, copy_chain, home_readers, reaches  # noqa: E402
from dead_patches_targets import collect  # noqa: E402
from closed import closed  # noqa: E402


def files() -> tuple[list[Path], list[Path]]:
    """Код приложения (core/ без core/tests) и проверки (core/tests): из git, без него — все *.py в core/."""
    try:
        listed = subprocess.run(["git", "ls-files", "-co", "--exclude-standard", "--", "core"], cwd=ROOT,
                                capture_output=True, text=True, check=True).stdout.split("\n")
        paths = [ROOT / f for f in listed if f.endswith(".py")]
    except (OSError, subprocess.CalledProcessError):
        paths = list((ROOT / "core").rglob("*.py"))
    paths = sorted(p for p in paths if p.is_file() and not closed(p.relative_to(ROOT)))  # без core/closed
    tests = [p for p in paths if p.relative_to(ROOT).parts[:2] == ("core", "tests")]
    return [p for p in paths if p not in tests], tests


def short(dotted: str) -> str:
    return dotted.removeprefix("core.")


def main() -> int:
    app, tests = files()
    index, dynamic = build(app)
    patches = collect(tests)
    dead, missing, unsure, skipped = [], [], [], Counter()
    half: dict[str, tuple[list, list]] = defaultdict(lambda: ([], []))
    for p in patches:
        if p.skip:
            skipped[p.skip] += 1
        elif p.name not in names_of(p.module):
            missing.append(f"{p.at} {short(p.module)}.{p.name} — нет имени {p.name} в {p.module}")
        elif not index.get((p.module, p.name)):
            if p.module in dynamic:
                unsure.append(f"{p.at} {short(p.module)}.{p.name} — не уверен: через модуль не читают, но его читают "
                              f"getattr с переменной: {', '.join(dynamic[p.module][:3])}")
            else:
                dead.append(f"{p.at} {short(p.module)}.{p.name} — мёртвая: через {short(p.module)} это имя при вызове "
                            f"не читает никто")
        else:
            chain = copy_chain(p.module, p.name)
            homes = [f"{short(h)}.{f}" for h, n in chain for f in sorted(home_readers(index, h, n))
                     if reaches(index, p.module, h, f)]
            if homes:
                ats, info = half[f"{short(p.module)}.{p.name}"]
                ats.append(p.at)
                info[:] = [" → ".join(short(h) for h, _ in chain), homes]
    for line in dead + missing:
        print(line)
    for line in unsure:
        print(line)
    for target, (ats, (chain, homes)) in sorted(half.items()):
        print(f"полуживая: {target} ({len(ats)}×) — копия из {chain}, дома читают: {', '.join(homes)}; {ats[0]}")
    if skipped:
        print("пропущено: " + ", ".join(f"{why} {n}" for why, n in skipped.most_common()))
    print(f"dead_patches: {len(patches)} patches, {len(dead)} dead, {len(missing)} missing, "
          f"{sum(len(a) for a, _ in half.values())} half-alive, {len(unsure)} unsure, {sum(skipped.values())} skipped")
    return 1 if dead or missing else 0


if __name__ == "__main__":
    raise SystemExit(main())
