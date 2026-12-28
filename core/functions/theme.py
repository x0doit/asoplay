"""
Тема EDDAS: версии файлов по содержимому, поколения сборок, наборы CSS и оболочка SPA с подстановками.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Как у Anime Social (core/functions/assets.functions.php): наборы — в манифесте темы design/EDDAS/assets.json, оболочка
index.html и манифест приложения ссылаются на них подстановками: {asset:css/site} — адрес набора CSS
/design/EDDAS/bundles/{набор}.{ключ}.css (ключ — sha256 тела); {modules:js/app} — importmap всех модулей от входа,
таблица ленивых частей (#av-lazy-parts) и modulepreload статических; {asset:js/app} и {file:путь} — адрес файла с
версией. Граф модулей и тело набора —
core/functions/theme_build.py, маршруты — core/static.py. Версия — sha256 содержимого, 12 знаков; в адресах оболочки
она запоминается по времени изменения и размеру. Файла нет (значки и 01-comments.css вне git) — адрес без версии.

Тема сверяется с диском не чаще раза в FRESH_FOR секунд; поколение — подпись файлов и всё, что из неё собрано. Сборка
пишет в словари того поколения, в котором началась. Сборка упала — одна строка ERROR на поколение и последняя удачная
до следующей правки файлов; удачной ещё не было (первый запуск после выпуска) — исключение и 500.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import stat
import time
from typing import Any, Callable

from core.config import env
from core.functions import theme_build

log = logging.getLogger("asoplay.theme")

THEME = env.ROOT / "design" / "EDDAS"
URL = "/design/EDDAS"
RESOURCES = ("js", "css", "fonts", "img")
FRESH_FOR = 2.0  # секунд: как часто сверять тему с диском

_hashes: dict[str, tuple[tuple[int, int], str]] = {}
_state: dict[str, Any] = {"at": 0.0, "sig": None, "texts": {}, "bundles": {}, "build": None, "failed": {}}
_last_good: dict[tuple[str, str], Any] = {}  # («bundle» или «text», имя) → последняя удачная сборка
_PLACEHOLDER = re.compile(r"\{(asset|modules|file):([\w./-]+)\}")


class UnknownBundle(KeyError):
    """Набора с таким именем нет в манифесте темы: не было — маршрут набора 404; был — его последняя удачная сборка."""


def digest(data: bytes) -> str:
    """Версия байтов: sha256, 12 знаков."""
    return hashlib.sha256(data).hexdigest()[:12]


def version(rel: str) -> str:
    """Версия файла темы (путь от design/EDDAS) для адреса в оболочке; файла нет или он не читается — ""."""
    try:
        st = (THEME / rel).stat()
        if (cached := _hashes.get(rel)) and cached[0] == (st.st_mtime_ns, st.st_size):
            return cached[1]
        current = digest((THEME / rel).read_bytes())
    except OSError:
        return ""
    _hashes[rel] = ((st.st_mtime_ns, st.st_size), current)
    return current


def file_url(rel: str) -> str:
    """Адрес файла темы с версией; файла нет — без версии."""
    current = version(rel)
    return f"{URL}/{rel}?v={current}" if current else f"{URL}/{rel}"


def manifest() -> dict[str, Any]:
    """Манифест темы: {"css": {набор: [файл или {"file": файл, "optional": true}]}, "js": {набор: входной модуль}}."""
    return json.loads((THEME / "assets.json").read_text(encoding="utf-8"))


def _signature() -> tuple | None:
    """Подпись темы: (путь, время изменения, размер) — один stat на файл; пропавший между обходом и stat (временный
    файл выкладки) пропускается. Сам обход сорвался — None, сверка в следующий раз."""
    try:
        paths = [p for folder in RESOURCES for p in (THEME / folder).rglob("*")]
    except OSError:
        return None
    entries = []
    for path in paths + [THEME / "index.html", THEME / "manifest.webmanifest", THEME / "assets.json"]:
        try:
            st = path.stat()
        except OSError:
            continue
        if stat.S_ISREG(st.st_mode):
            entries.append((path.relative_to(THEME).as_posix(), st.st_mtime_ns, st.st_size))
    return tuple(sorted(entries))


def _refresh() -> dict[str, Any]:
    """Сверить тему с диском не чаще раза в FRESH_FOR секунд; изменилась — новое поколение (новые словари сборок)."""
    now = time.monotonic()
    if _state["sig"] is not None and now - _state["at"] < FRESH_FOR:
        return _state
    sig = _signature()
    if sig is None:
        return _state
    if sig != _state["sig"]:
        _state.update(sig=sig, texts={}, bundles={}, build=None, failed={})
    _state["at"] = now
    return _state


def _generation() -> dict[str, Any]:
    """Словари текущего поколения — их берёт сборка до начала и пишет только в них."""
    state = _refresh()
    return {key: state[key] for key in ("texts", "bundles", "failed")}


def _built(gen: dict[str, Any], store: dict, key: tuple[str, str], build: Callable[[], Any]) -> Any:
    """Сборка в словарь store своего поколения: сбой — ERROR раз на поколение и последняя удачная, её нет —
    исключение."""
    name = key[1]
    if name in store:
        return store[name]
    try:
        value = build()
    except Exception as exc:
        good = _last_good.get(key)
        if isinstance(exc, UnknownBundle) and good is None and key[0] == "bundle":
            raise  # такого набора не было: маршрут — 404, без строки в журнале
        if key not in gen["failed"]:
            gen["failed"][key] = repr(exc)
            log.error("Theme %s %s failed to build (%s: %s); %s", key[0], name, type(exc).__name__, exc,
                      "serving the last good build" if good is not None else "no good build yet")
        if good is None:
            raise
        store[name] = good
        return good
    store[name] = value
    if store is _state["bundles" if key[0] == "bundle" else "texts"]:  # сборка прежнего поколения — не «последняя»
        _last_good[key] = value
    return value


def _absolute_urls(css: str, base: str) -> str:
    """url() файла base — в абсолютные адреса темы с версией (theme_build.absolute_urls)."""
    return theme_build.absolute_urls(css, base, THEME, file_url)


def _build_bundle(name: str) -> tuple[str, str]:
    """Набор CSS name заново из манифеста: (ключ, тело); такого набора нет — UnknownBundle."""
    sets = manifest()["css"]
    if name not in sets:
        raise UnknownBundle(name)
    body = theme_build.bundle_body(name, sets[name], THEME, _absolute_urls)
    return digest(body.encode("utf-8")), body


def _bundle(gen: dict[str, Any], name: str) -> tuple[str, str]:
    """Набор в поколении gen; вложенный вызов из оболочки тему заново не сверяет."""
    return _built(gen, gen["bundles"], ("bundle", name), lambda: _build_bundle(name))


def css_bundle(name: str) -> tuple[str, str]:
    """Набор CSS из манифеста: (ключ, содержимое). Неизвестный набор — UnknownBundle (KeyError)."""
    return _bundle(_generation(), name)


def _expand(gen: dict[str, Any], found: re.Match) -> str:
    """Подстановка оболочки — в адрес или в теги."""
    kind, name = found.groups()
    if kind == "file":
        return file_url(name)
    group, _, set_name = name.partition("/")
    if group == "css":
        return f"{URL}/bundles/{set_name}.{_bundle(gen, set_name)[0]}.css"
    entry = manifest()["js"][set_name]
    return file_url(entry) if kind == "asset" else theme_build.tags(THEME, URL, entry, file_url)


def expanded(rel: str) -> str:
    """Файл темы (оболочка, манифест приложения) с подставленными наборами и версиями."""
    gen = _generation()
    return _built(gen, gen["texts"], ("text", rel),
                  lambda: _PLACEHOLDER.sub(lambda m: _expand(gen, m), (THEME / rel).read_text(encoding="utf-8")))


def shell() -> str:
    """Оболочка SPA с подставленными наборами и версиями."""
    return expanded("index.html")


def build_version() -> str:
    """Версия сборки темы — для «Обзора» в панели: sha256 версий всех файлов темы, 12 знаков."""
    state = _refresh()
    sig, build = state["sig"], state["build"]
    if build is None:
        build = digest("\n".join(f"{rel}:{version(rel)}" for rel, _, _ in sig or ()).encode("utf-8"))
        if state["sig"] is sig:  # пока считали, поколение не сменилось
            state["build"] = build
    return build
