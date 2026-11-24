"""
Статика и оболочка SPA: папки темы design/EDDAS (js, css, fonts, img), наборы CSS, манифест приложения и маршруты
оболочки — последними, чтобы не перехватить маршруты API.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Подключает core/core.py последней строкой (mount): порядок маршрутов от этого зависит. Версии, наборы и оболочка —
core/functions/theme.py. Файл темы отдаётся из памяти, и его версия — sha256 тех же байтов: ?v= совпал с ней — на год
(immutable), без ?v= или с чужой — no-cache; ETag — та же версия, ответ 304 — с тем же Cache-Control. Шрифты .woff2 —
с типом font/woff2. Наружу — только четыре папки темы, наборы и манифест приложения: оболочка design/EDDAS/index.html,
assets.json, player/ и tests/ файлами не отдаются.

Адреса до шага 6 (/app.js, /styles.css, /js/…, /assets/…) — 404, переходников нет. Устаревший ?v= файла темы получает
текущий файл с no-cache: ленивый модуль вкладки, открытой до выпуска, связывается со старым графом, а ошибку загрузки
или связывания account.js показывает просьбой перезагрузить страницу.

У оболочки CSP нет (CSP — только у кадров плеера и /proxy/img), поэтому встроенный importmap проходит. Появится CSP
у оболочки — importmap нужен hash или nonce.
"""
from __future__ import annotations

import mimetypes
import os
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


class _Resources(StaticFiles):
    """Папка ресурсов темы. Путь, метод и выход за папку проверяет StaticFiles; ответ собирается здесь."""

    def __init__(self, folder: str):
        """folder — одна из theme.RESOURCES."""
        super().__init__(directory=str(theme.THEME / folder))
        self.folder = folder

    def file_response(self, full_path, stat_result, scope, status_code: int = 200) -> Response:
        """Файл из памяти: immutable — только если ?v= равен версии отдаваемых байтов; ETag — она же, 304 — с тем же
        Cache-Control. Файл пропал между проверкой пути и чтением — 404."""
        try:
            body = Path(full_path).read_bytes()
        except OSError:
            raise HTTPException(404) from None
        current = theme.digest(body)
        asked = parse_qs(scope.get("query_string", b"").decode("latin-1")).get("v", [""])[0]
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


def mount(app: FastAPI) -> None:
    """Статика и оболочка SPA на app: манифест, наборы и папки темы; маршруты оболочки — последними."""
    # Адрес манифеста прежний: установленные на «Домой» приложения его помнят
    app.get("/manifest.webmanifest", include_in_schema=False)(_app_manifest)
    app.get(f"{theme.URL}/bundles/{{file}}", include_in_schema=False)(_bundle)
    for folder in theme.RESOURCES:
        app.mount(f"{theme.URL}/{folder}", _Resources(folder), name=f"theme-{folder}")

    # Маршруты оболочки (главная, каталог, тренды, аккаунт…) — последними: не перехватить /search, /episodes и т. п.
    title_pages.register_shell_routes(app)
