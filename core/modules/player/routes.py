"""
Прокси плеера: /player/… — тот же origin и фильтр рекламы на уровне запросов.

Автор: Чепела Даниэль Максимович.

JavaScript браузера не может блокировать запросы внутри чужого iframe. Прокси грузит встроенный плеер через наш
origin, переписывает адреса ресурсов на /player/proxy, проверяет каждый запрос по спискам AdGuard и встраивает небольшой
мост: он блокирует всплывающие окна и переписывает адреса создаваемых скриптов, картинок, медиа, fetch и XHR, пока они
не ушли к чужим.

Здесь — маршруты /player/… в прежнем порядке. Части пакета снизу вверх: urls (адреса), content (типы содержимого),
client (клиент httpx), headers (заголовки), frame (кадры из темы), ads (реклама в ответах), rewrite_assets (CSS, m3u8,
JS), dash (манифесты DASH), rewrite (страницы), cvh, fetch (запрос к источнику), aksor (документ Aksor на /video/<id>),
hosts (VK), kodik (зеркала Kodik; Kodik в нашем кадре — kodik_own), cdn_check (проба CDN Kodik), kodik_foreign
(разметка другой озвучки Kodik; выбор — kodik_choice, длина серии — kodik_closed). core.py берёт отсюда router,
kodik_router, startup и shutdown. Заявленный краулер — 403 на всём /player/… до обработчика
(core/functions/crawlers.py).
"""
from __future__ import annotations

import re
from urllib.parse import urlparse, urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response

from core.classes.adblock import engine as adblock
from core.functions import crawlers, site_settings
from core.functions.player_hosts import is_disabled_player_url, is_retired_player_url, proxy_url_refusal, vk_video_ref
from core.modules.player import cdn_check, cvh as player_cvh, fetch as player_fetch, kodik_foreign, kodik_own
from core.modules.player.aksor import aksor_video_path
from core.modules.player.client import _log_refusal
from core.modules.player.cvh import _is_cvh_iframe_url
from core.modules.player.frame import (_HLS_JS, _HLS_VERSION, _KODIK_SKIN_CSS, _SHIELD_LOGGER_JS, _cvh_error_frame,
                                       _player_off_frame)
from core.modules.player.headers import _headers_for_upstream
from core.modules.player.hosts import _vk_frame
from core.modules.player.urls import _is_kodik_base, _path_proxy_url, _proxy_url, _valid_http_url
# Вход пакета для core.py: он берёт отсюда router, kodik_router, startup и shutdown
from core.modules.player.client import shutdown, startup  # noqa: F401
from core.modules.player.kodik import kodik_router  # noqa: F401

router = APIRouter(prefix="/player", dependencies=[Depends(crawlers.refuse)])


@router.get("/asoplay-shield.js", include_in_schema=False)
def asoplay_shield_js():
    """Скрипт журнала защиты кадра (design/EDDAS/player/shield.js)."""
    return Response(
        _SHIELD_LOGGER_JS,
        media_type="application/javascript",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/kodik-skin.css", include_in_schema=False)
def kodik_skin_css():
    """Оформление плеера Kodik из темы; нет файла — 404."""
    if not _KODIK_SKIN_CSS.is_file():
        raise HTTPException(404)
    return Response(
        _KODIK_SKIN_CSS.read_bytes(),
        media_type="text/css",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/hls.js", include_in_schema=False)
def hls_js(v: str = ""):
    """hls.js чистому кадру (design/EDDAS/player/vendor/hls, frame.py): с версией файла в адресе — кеш на год, без неё
    или с чужой — no-cache; файла нет — 404."""
    if not _HLS_JS:
        raise HTTPException(404)
    cache = "public, max-age=31536000, immutable" if v == _HLS_VERSION else "no-cache"
    return Response(_HLS_JS, media_type="application/javascript", headers={"Cache-Control": cache})


@router.get("/frame")
async def frame(request: Request, url: str = Query(..., min_length=8)):
    """Кадр плеера по адресу: VK и CVH — в чистом кадре; снятый хост — 403 сразу; выключенный вид (в панели или
    автоматом) — кадр ошибки player_off; прочее — после проверки хоста переход на /player/documents."""
    if is_retired_player_url(url):
        raise HTTPException(403, "player disabled")
    if site_settings.player_off(url):
        return _player_off_frame()
    vk_ref = vk_video_ref(url)
    if vk_ref:
        return await _vk_frame(request, vk_ref)
    if is_disabled_player_url(url):
        raise HTTPException(403, "player disabled")
    if _is_cvh_iframe_url(url):
        return await player_cvh._cvh_frame(request, url)
    if not _valid_http_url(url) or urlsplit(url).username or urlsplit(url).password:
        raise HTTPException(400, "invalid player url")
    refusal = proxy_url_refusal(url)
    if refusal:
        _log_refusal(urlsplit(url).hostname or "", refusal)
        # Кадр, а не JSON: зритель видит в окне плеера строку по-русски, как при других ошибках кадра
        return _cvh_error_frame("Этот плеер не поддерживается", "unsupported", status_code=403)
    # Плеер Aksor читает номер видео из пути от корня: его документ — на /video/<id> нашего сайта (aksor.py)
    aksor_path = aksor_video_path(url)
    if aksor_path:
        return RedirectResponse(aksor_path, status_code=307)
    return RedirectResponse(_path_proxy_url(url, url, document=True), status_code=307)


@router.get("/modules/{scheme}/{host}/{path:path}")
async def player_module(request: Request, scheme: str, host: str, path: str):
    """ESM-модуль плеера через прокси."""
    return await _path_resource(request, scheme, host, document=False)


@router.get("/documents/{scheme}/{host}/{path:path}")
async def player_document(request: Request, scheme: str, host: str, path: str):
    """Документ кадра плеера через прокси."""
    return await _path_resource(request, scheme, host, document=True)


async def _path_resource(request: Request, scheme: str, host: str, *, document: bool):
    """Модуль или документ по пути /player/modules|documents/схема/хост/…: адрес источника — из сырого пути и query."""
    if scheme not in {"http", "https"} or not re.fullmatch(r"[A-Za-z0-9.-]+(?::[0-9]+)?", host):
        raise HTTPException(400, "invalid resource origin")
    # Хвост берётся сырым, чтобы закодированные слеши и query значили то же, что у источника.
    kind = "documents" if document else "modules"
    prefix = f"/player/{kind}/{scheme}/{host}/".encode("ascii")
    raw_path = request.scope.get("raw_path", b"").split(b"?", 1)[0]
    if not raw_path.startswith(prefix):
        raise HTTPException(400, "invalid resource path")
    url = f"{scheme}://{host}/" + raw_path[len(prefix):].decode("ascii")
    query = request.scope.get("query_string", b"").decode("ascii")
    if query:
        url += "?" + query
    response = (await player_fetch._fetch(request, url, url, frame=True) if document
                else await player_fetch._fetch(request, url, url))
    response.headers["Cache-Control"] = "no-store"
    return response


def _is_kodik_cdn_probe(url: str) -> bool:
    """Адрес пробы CDN Kodik — только https://cloud.solodcdn.com/test/<32 hex>:<10 цифр>/g."""
    parsed = urlparse(url)
    return (
        parsed.scheme == "https"
        and parsed.netloc.lower() == "cloud.solodcdn.com"
        and not parsed.params and not parsed.fragment
        and re.fullmatch(r"/test/[0-9a-f]{32}:[0-9]{10}/g", parsed.path) is not None
        and (not parsed.query or re.fullmatch(r"_=[0-9]+", parsed.query) is not None)
    )


@router.get("/cdn-check")
async def kodik_cdn_check(request: Request, url: str = Query(...), base: str = Query(...)):
    """Проба CDN Kodik с сервера: отвечает ли она; в ответе available, upstream_status и reason — один ответ о хосте
    на всех (cdn_check)."""
    if not _is_kodik_cdn_probe(url) or not _valid_http_url(base) or not _is_kodik_base(base):
        raise HTTPException(400, "invalid Kodik CDN probe")
    return JSONResponse(
        await cdn_check.answer(url, _headers_for_upstream(request, url, base)),
        headers={"Cache-Control": "no-store", "Access-Control-Allow-Origin": "*"},
    )


@router.get("/kodik-marks")
async def kodik_foreign_marks(key: str = "", url: str = "", d: str = ""):
    """Опенинг и эндинг другой озвучки Kodik той же серии — кадру без своего опенинга (kodik_foreign): key — ключ
    серии oldyummy или yummy_anime, url — адрес кадра (исключает его озвучку), d — длина серии; плохие — 400 до
    запросов к Kodik."""
    return JSONResponse(await kodik_foreign.answer(key, url, d), headers={"Cache-Control": "no-store"})


@router.api_route("/proxy", methods=["GET", "POST", "HEAD", "OPTIONS"])
async def proxy(
    request: Request,
    url: str = Query(..., min_length=8),
    base: str | None = Query(None),
):
    """Ресурс плеера через прокси; OPTIONS — ответ CORS."""
    if request.method == "OPTIONS":
        return Response(headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*"})
    kodik_own.fallback_seen(request, url)  # кадр с потоком напрямую ушёл на запасной путь — строкой в журнал
    return await player_fetch._fetch(request, url, base, frame=False)


@router.api_route("/cvh-api/{path:path}", methods=["GET", "POST", "HEAD", "OPTIONS"])
async def cvh_api(request: Request, path: str):
    """API CVH (plapi.cdnvideohub.com) через прокси; рекламные ключи вырезает _fetch."""
    if request.method == "OPTIONS":
        return Response(headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*"})
    url = f"https://plapi.cdnvideohub.com/{path.lstrip('/')}"
    if request.url.query:
        url = f"{url}?{request.url.query}"
    return await player_fetch._fetch(request, url, "https://player.cdnvideohub.com/", frame=False)


@router.get("/debug/check")
def debug_check(url: str = Query(..., min_length=4)):
    """Отладка: блокирует ли adblock адрес и каким он станет через прокси."""
    blocked, reason = adblock.should_block(url)
    return {"blocked": blocked, "reason": reason, "proxied": _proxy_url(url, url)}
