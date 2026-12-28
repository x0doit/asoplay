"""
Прокси плеера, часть: заголовки.

Автор: Чепела Даниэль Максимович.

Заголовки запроса к источнику (upstream_headers — и без запроса зрителя, для проб самопроверки) и ответа браузеру,
CSP кадра плеера и пустая песочница для страниц вне него; origin сайта, каким его видит браузер, и адреса его
страниц для кадра.
"""
from __future__ import annotations

import re
from typing import Iterable
from urllib.parse import urlparse

import httpx
from fastapi import Request

from core.config import config
from core.modules.player.urls import _ascii_url, _origin, _valid_http_url

_CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)

# Флаги кадра плеера на странице (createIframe в design/EDDAS/js/player/frame.js), без allow-same-origin: документ
# через прокси, открытый сам по себе, получает пустой origin — без cookies и хранилища сайта.
_FRAME_SANDBOX = "sandbox allow-scripts allow-presentation"
# Ответы, которые браузер может открыть сам как страницу. Вне документов плеера им — песочница без флагов: без
# скриптов и без origin сайта. Ответ без типа — тоже: браузер угадывает тип сам.
_PAGE_TYPES = {"", "text/html", "application/xhtml+xml", "image/svg+xml", "text/xml", "application/xml"}

_BLOCKED_HEADERS = {
    "connection",
    "content-encoding",
    "content-length",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "transfer-encoding",
    "upgrade",
}
_PASSTHROUGH_REQUEST_HEADERS = {
    "accept",
    "accept-language",
    "borth",  # им Alloha подписывает запрос плейлиста, без него отвечает 404
    "content-type",
    "range",
    "user-agent",
    "x-requested-with",
}
_VIDEO_HOST_SUFFIXES = (
    "okcdn.ru",
    "vkuser.net",
    "mycdn.me",
    "ok.ru",
)


def _headers_for_upstream(request: Request, url: str, base: str | None,
                          referer: str | None = None, *, document: bool = False) -> dict[str, str]:
    """Заголовки запроса к источнику от запроса браузера — upstream_headers по его заголовкам."""
    return upstream_headers(request.headers.items(), url, base, referer, document=document)


def upstream_headers(client_headers: Iterable[tuple[str, str]], url: str, base: str | None,
                     referer: str | None = None, *, document: bool = False) -> dict[str, str]:
    """Заголовки запроса к источнику: из заголовков клиента — только _PASSTHROUGH_REQUEST_HEADERS; видеохостам — свои
    Accept и User-Agent; Referer и Origin — от страницы (referer, base) или самого источника; без сжатия. Верхний
    запрос документа кадра (document) — без Referer и Origin: так его шлёт сам браузер в нашем кадре (у кадра
    referrerpolicy="no-referrer", design/EDDAS/js/player/frame.js; Origin на GET-навигацию не шлётся). Без запроса
    зрителя (проба самопроверки) заголовков клиента нет: агент — _CHROME_UA, остальное — по тем же правилам."""
    headers = {key: value for key, value in client_headers if key.lower() in _PASSTHROUGH_REQUEST_HEADERS}
    upstream_host = urlparse(url).netloc.lower()
    if upstream_host.endswith(_VIDEO_HOST_SUFFIXES):
        for key in [key for key in headers if key.lower() in {"accept", "user-agent"}]:
            headers.pop(key, None)
        headers["Accept"] = "video/webm,video/ogg,video/*;q=0.9,*/*;q=0.5"
        headers["User-Agent"] = _CHROME_UA
    elif not any(key.lower() == "user-agent" for key in headers):
        # setdefault не видел ключа браузера в нижнем регистре: CDN получали два агента, и часть отвечала 403.
        headers["User-Agent"] = _CHROME_UA
    if not document:
        referer = referer or (base if base and _valid_http_url(base) else _origin(url))
        referer = _ascii_url(referer)
        headers["Referer"] = referer
        headers["Origin"] = _origin(referer).rstrip("/")
    headers["Accept-Encoding"] = "identity"
    return headers


_HOST_HEADER_RE = re.compile(r"[A-Za-z0-9.-]+(?::[0-9]{1,5})?")


def _site_origin(request: Request) -> str:
    """Origin самого сайта, каким его видит браузер: nginx присылает Host и X-Forwarded-Proto."""
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "").split(",")[0].strip().lower()
    host = (request.headers.get("host") or "").strip()
    return f"{proto}://{host}" if proto in {"http", "https"} and _HOST_HEADER_RE.fullmatch(host) else ""


def _page_origins(request: Request) -> list[str]:
    """Адреса страниц сайта, от которых кадр плеера принимает перемотку и полный экран: сайт, каким его видит браузер,
    AV_SITE_URL и AV_ALLOWED_ORIGINS — как у живого соединения. Кадр может прийти с другого адреса, чем страница
    (локально страница 127.0.0.1, кадр — localhost), поэтому одного адреса запроса мало."""
    found = [_site_origin(request), config.SITE_URL, *(o for o in config.ALLOWED_ORIGINS if o != "*")]
    return list(dict.fromkeys(o.rstrip("/") for o in found if o))


def _response_headers(upstream: httpx.Response, *, html_frame: bool = False, origin: str = "") -> dict[str, str]:
    """Заголовки ответа браузеру: CORS, кеш и нужные от источника. Кадру плеера (html_frame) — своя CSP с песочницей и
    origin сайта; странице вне кадра — пустая песочница."""
    headers: dict[str, str] = {
        "Access-Control-Allow-Origin": "*",
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Cache-Control": "no-store" if html_frame else "public, max-age=300",
    }
    for key, value in upstream.headers.items():
        lk = key.lower()
        if lk in _BLOCKED_HEADERS:
            continue
        if lk in {"content-type", "accept-ranges", "content-range", "last-modified", "etag"}:
            headers[key] = value
    if html_frame:
        # У кадра в песочнице origin пустой, и Safari тогда не пускает fetch/XHR к нашему же серверу
        # по 'self' (у Kodik падал /ftor на iPhone), поэтому origin назван явно.
        own = f"'self' {origin}" if origin else "'self'"
        headers["Content-Security-Policy"] = (
            f"default-src {own} data: blob:; "
            f"script-src {own} 'unsafe-inline' 'unsafe-eval' blob:; "
            f"style-src {own} 'unsafe-inline' data:; "
            f"img-src {own} data: blob:; "
            f"font-src {own} data:; "
            f"media-src {own} data: blob: https://*.okcdn.ru https://*.mycdn.me https://*.ok.ru; "
            f"connect-src {own} data: blob: "
            "https://plapi.cdnvideohub.com https://api.ok.ru https://api.mycdn.me "
            "https://api.okcdn.ru https://videotestapi.ok.ru https://apitest.ok.ru; "
            f"frame-src {own} data: blob:; "
            f"worker-src {own} blob:; "
            f"object-src 'none'; base-uri 'none'; form-action 'none'; {_FRAME_SANDBOX}"
        )
    elif (upstream.headers.get("content-type") or "").split(";", 1)[0].strip().lower() in _PAGE_TYPES:
        headers["Content-Security-Policy"] = "sandbox"
    return headers
