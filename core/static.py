"""
Статика и оболочка SPA: styles.css, app.js и манифест из корня проекта, папки /js и /assets, маршруты оболочки —
последними, чтобы не перехватить маршруты API.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Подключает core/core.py последней строкой (mount): порядок маршрутов от этого зависит. Версии файлов и importmap —
следующий шаг плана рефакторинга (docs/internal/asoplay-refactor-plan.md).
"""
from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from core.config import env
from core.modules import title_pages

# ---------- static assets + SPA shell ----------
# app.js, /js/*.js, styles.css are served from the project root as-is so the
# dev workflow (open index.html via Live Server) and the production workflow
# (uvicorn serving everything) stay on the same file tree.
class _StaticAssets(StaticFiles):
    """Статика из папки: js, css и картинки — с кешем на сутки."""

    async def get_response(self, path, scope):
        """Ответ StaticFiles; удачный для js, css и картинок — с кешем на сутки."""
        resp = await super().get_response(path, scope)
        if resp.status_code == 200:
            # Long cache for static assets; index.html (served via title_pages
            # / shell routes) has its own short TTL.
            if path.endswith((".js", ".css", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".ico")):
                resp.headers["Cache-Control"] = "public, max-age=86400"
        return resp


_ASSET_DIRS = [
    ("/styles.css", env.ROOT / "styles.css"),
    ("/app.js", env.ROOT / "app.js"),
]


def _file_route(app: FastAPI, route: str, path: Path, media: str | None = None) -> None:
    """Отдать файл path по адресу route с кешем на минуту; файла нет — 404."""
    @app.get(route, include_in_schema=False)
    def _serve():
        """Файл с типом по расширению."""
        if not path.is_file():
            raise HTTPException(404)
        data = path.read_bytes()
        ct = media or (
            "text/css" if path.suffix == ".css"
            else "application/javascript" if path.suffix == ".js"
            else "application/octet-stream"
        )
        return Response(
            data, media_type=ct,
            headers={"Cache-Control": "public, max-age=60"},
        )


def mount(app: FastAPI) -> None:
    """Статика и оболочка SPA на app — в прежнем порядке; маршруты оболочки — последними."""
    for _route, _path in _ASSET_DIRS:
        _file_route(app, _route, _path)
    # Имя, цвет и значки для «На экран „Домой“»; значки лежат в /assets/icons
    _file_route(app, "/manifest.webmanifest", env.ROOT / "manifest.webmanifest", "application/manifest+json")

    # Serve the whole /js/ directory if present (split frontend modules live here).
    _JS_DIR = env.ROOT / "js"
    if _JS_DIR.is_dir():
        app.mount("/js", _StaticAssets(directory=str(_JS_DIR)), name="js")

    # Brand assets: logos, icons. Directory is created on startup so /assets always
    # resolves (empty 404 until files are added).
    _ASSETS_DIR = env.ROOT / "assets"
    _ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    app.mount("/assets", _StaticAssets(directory=str(_ASSETS_DIR)), name="assets")

    # Shell routes (home, catalog, trending, account...) go LAST so they don't
    # eat API routes like /search or /episodes.
    title_pages.register_shell_routes(app)
