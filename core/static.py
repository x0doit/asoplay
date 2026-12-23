"""
Статика и оболочка SPA: папки темы design/EDDAS (js, css, fonts, img), наборы CSS, манифест приложения и маршруты
оболочки — последними, чтобы не перехватить маршруты API.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

core/core.py подключает это двумя вызовами: mount_theme — до маршрутов API (запрос файла темы не перебирает их), а
mount_shell — последней строкой (маршруты оболочки не перехватят API). Версии, наборы и оболочка —
core/functions/theme.py. Файл темы отдаётся из памяти, и его версия — sha256 тех же байтов: ?v= совпал с ней — на год
(immutable), без ?v= или с чужой — no-cache; ETag — та же версия, ответ 304 — с тем же Cache-Control. Шрифты .woff2 —
с типом font/woff2. Наружу — только четыре папки темы, наборы и манифест приложения: оболочка design/EDDAS/index.html,
assets.json, player/, errors/ и tests/ файлами не отдаются.

Путь файла проверяет сам StaticFiles.lookup_path (выход за папку, нулевой байт, длинное имя — 404), а его итог для
найденного файла помнится на theme.FRESH_FOR секунд, как сверка темы: поиск уходит в поток раз в 2 с на путь, а не на
каждый запрос; промахи не помнятся. Байты и версия файла — тоже на FRESH_FOR и при том же времени изменения и размере:
файл, переписанный на диске, отдаётся новыми байтами и версией не позже чем через 2 с, удалённый — 404 не позже чем
через 2 с. ?v= запроса, не равный версии из кеша, — сверка сразу, поиском и чтением: оболочка пересобирается в своё
окно, и новый адрес из её importmap получает новые байты, а не прежние. Версия всегда — от тех байтов, что ушли.

Адреса до шага 6 (/app.js, /styles.css, /js/…, /assets/…) — 404, переходников нет. Устаревший ?v= файла темы получает
текущий файл с no-cache: ленивый модуль вкладки, открытой до выпуска, связывается со старым графом, а ошибку загрузки
или связывания account.js показывает просьбой перезагрузить страницу.

У оболочки CSP нет (CSP — только у кадров плеера и /proxy/img), поэтому встроенный importmap проходит. Появится CSP
у оболочки — importmap нужен hash или nonce.
"""
from __future__ import annotations

import mimetypes
import os
import time
from pathlib import Path
from urllib.parse import parse_qs

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from core.functions import theme
from core.modules import title_pages

IMMUTABLE = "public, max-age=31536000, immutable"
_TYPES = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2",
          ".png": "image/png", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8"}


def _media_type(path: str) -> str:
    """Тип файла темы по расширению; незнакомое — как его знает mimetypes."""
    ext = os.path.splitext(path)[1].lower()
    return _TYPES.get(ext) or mimetypes.guess_type(path)[0] or "application/octet-stream"


def _not_modified(scope, current: str) -> bool:
    """If-None-Match запроса называет версию current (или «*»)."""
    asked = dict(scope.get("headers") or []).get(b"if-none-match", b"").decode("latin-1")
    tags = {tag.strip().removeprefix("W/").strip('"') for tag in asked.split(",") if tag.strip()}
    return "*" in tags or current in tags


_clock = time.monotonic  # часы кеша путей и байтов (проверки ставят свои)


def _asked(scope) -> str:
    """?v= запроса — версия, которую страница ждёт; нет — ""."""
    return parse_qs(scope.get("query_string", b"").decode("latin-1")).get("v", [""])[0]


class _Resources(StaticFiles):
    """Папка ресурсов темы. Путь, метод и выход за папку проверяет StaticFiles; ответ собирается здесь. _found — путь
    запроса → (когда, полный путь, stat) найденного файла; _held — полный путь → (когда, (mtime_ns, size), байты,
    версия)."""

    def __init__(self, folder: str):
        """folder — одна из theme.RESOURCES."""
        super().__init__(directory=str(theme.THEME / folder))
        self.folder = folder
        self._found: dict[str, tuple] = {}
        self._held: dict[str, tuple] = {}

    async def get_response(self, path: str, scope) -> Response:
        """Свежий итог поиска этого пути (моложе FRESH_FOR) — файл сразу, без потока; иначе — как у StaticFiles: 405,
        401, 404, поиск через lookup_path. ?v= есть и не равен версии из кеша — файл сверяется сразу (поиск и чтение):
        оболочка пересобирается в своё окно, и адрес с новой версией из её importmap получает новые байты, а не
        прежние под чужой версией."""
        if scope["method"] in ("GET", "HEAD"):
            found = self._found.get(path)
            if found is not None and _clock() - found[0] < theme.FRESH_FOR:
                asked, held = _asked(scope), self._held.get(found[1])
                if not asked or (held is not None and held[3] == asked):
                    return self._respond(found[1], found[2], scope)
        return await super().get_response(path, scope)

    def file_response(self, full_path, stat_result, scope, status_code: int = 200) -> Response:
        """StaticFiles нашёл обычный файл: итог поиска — в _found (ключ — тот же путь запроса, что у get_response)."""
        self._found[self.get_path(scope)] = (_clock(), full_path, stat_result)
        return self._respond(full_path, stat_result, scope, status_code)

    def _respond(self, full_path, stat_result, scope, status_code: int = 200) -> Response:
        """Файл из памяти: immutable — только если ?v= равен версии отдаваемых байтов; ETag — она же, 304 — с тем же
        Cache-Control. Байты и версия — из _held, пока они моложе FRESH_FOR, время изменения с размером те же и ?v= нет
        или он равен их версии; иначе файл читается заново. Файл пропал между проверкой пути и чтением — 404."""
        now, stamp, asked = _clock(), (stat_result.st_mtime_ns, stat_result.st_size), _asked(scope)
        held = self._held.get(full_path)
        if (held is None or held[1] != stamp or now - held[0] >= theme.FRESH_FOR
                or (asked and asked != held[3])):
            try:
                body = Path(full_path).read_bytes()
            except OSError:
                raise HTTPException(404) from None
            held = self._held[full_path] = (now, stamp, body, theme.digest(body))
        body, current = held[2], held[3]
        headers = {"Cache-Control": IMMUTABLE if asked == current else "no-cache", "ETag": f'"{current}"'}
        if _not_modified(scope, current):
            return Response(status_code=304, headers=headers)
        if scope.get("method") == "HEAD":
            return Response(status_code=status_code, media_type=_media_type(full_path),
                            headers={**headers, "Content-Length": str(len(body))})
        return Response(body, status_code=status_code, media_type=_media_type(full_path), headers=headers)


def _bundle(file: str) -> Response:
    """Набор CSS: ключ совпал — на год; чужой ключ (страница до обновления) — текущий набор, no-cache; неизвестный
    набор — 404."""
    name, _, rest = file.partition(".")
    key, _, ext = rest.partition(".")
    if ext != "css":
        raise HTTPException(404)
    try:
        current, body = theme.css_bundle(name)
    except theme.UnknownBundle:  # сломанный манифест — не 404, а сбой сборки (ERROR и последняя удачная или 500)
        raise HTTPException(404) from None
    return Response(body, media_type="text/css; charset=utf-8",
                    headers={"Cache-Control": IMMUTABLE if key == current else "no-cache"})


def _app_manifest() -> Response:
    """Манифест приложения — имя, цвет и значки для «На экран „Домой“» с версиями значков; no-cache."""
    return Response(theme.expanded("manifest.webmanifest"), media_type="application/manifest+json",
                    headers={"Cache-Control": "no-cache"})


def mount_theme(app: FastAPI) -> None:
    """Папки темы, наборы и манифест приложения на app — core/core.py зовёт это до маршрутов API: адреса /design/EDDAS/…
    и /manifest.webmanifest у API не заняты, а запрос файла темы (их ~100 на заход) не перебирает маршруты API."""
    for folder in theme.RESOURCES:
        app.mount(f"{theme.URL}/{folder}", _Resources(folder), name=f"theme-{folder}")
    app.get(f"{theme.URL}/bundles/{{file}}", include_in_schema=False)(_bundle)
    # Адрес манифеста прежний: установленные на «Домой» приложения его помнят
    app.get("/manifest.webmanifest", include_in_schema=False)(_app_manifest)


def mount_shell(app: FastAPI) -> None:
    """Маршруты оболочки (главная, каталог, тренды, аккаунт…) на app — core/core.py зовёт это последней строкой: не
    перехватить /search, /episodes и т. п."""
    title_pages.register_shell_routes(app)
