"""
Страницы ошибок для браузера: неизвестный адрес — оболочка «Страница не найдена» (404), непойманный сбой — тёмная
страница 500 без подробностей.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Кому отдать страницу, решает core/api/http.py: только запросу страницы (GET с text/html в Accept, не /api/…),
остальным — прежний JSON или текст. Оболочка та же, что у тайтлов (core/modules/title_render.py): тёмная, пока
зритель не выбрал тему, а дальше — в его теме. Страница 500 — design/EDDAS/errors/500.html: без скриптов и внешних
запросов, всегда тёмная. Сбой и его трасса остаются в журнале сервера, наружу не идут.
"""
from __future__ import annotations

import html

from fastapi.responses import HTMLResponse, PlainTextResponse, Response

from core.config.config import SITE_NAME, SITE_URL
from core.functions import theme
from core.modules import title_render

PAGE_500 = theme.THEME / "errors" / "500.html"


def not_found() -> Response | None:
    """Оболочка «Страница не найдена» с 404: title, robots noindex и noscript со ссылкой на главную; no-cache,
    X-Robots-Tag noindex и Vary: Accept (тот же адрес без text/html получает JSON). Оболочка не собралась — None:
    тогда прежний JSON (сбой сборки тема уже записала в журнал)."""
    try:
        shell = title_render.read_shell()
    except Exception:
        return None
    shell = title_render.override_head(shell, title=f"Страница не найдена — {SITE_NAME}",
                                       description="Страница не найдена.", robots="noindex, follow")
    noscript = ("<noscript><h1>Страница не найдена</h1>"
                f'<p><a href="{html.escape(SITE_URL)}">На главную {html.escape(SITE_NAME)}</a></p></noscript>')
    shell = shell.replace("<!--av:head-extra-->", "", 1).replace("<!--av:preload-->", "", 1)
    shell = shell.replace("<!--av:noscript-->", noscript, 1)
    return HTMLResponse(shell, status_code=404,
                        headers={"Cache-Control": "no-cache", "X-Robots-Tag": "noindex", "Vary": "Accept"})


def server_error() -> Response:
    """Тёмная страница 500 без подробностей сбоя, no-store и X-Robots-Tag noindex. Файл читается при каждом сбое: он
    маленький, а сбои редки, и правка страницы видна без перезапуска. Не прочитался — прежний текст «Internal Server
    Error»."""
    try:
        body = PAGE_500.read_bytes()
    except OSError:
        return PlainTextResponse("Internal Server Error", status_code=500)
    return HTMLResponse(body, status_code=500, headers={"Cache-Control": "no-store", "X-Robots-Tag": "noindex"})
