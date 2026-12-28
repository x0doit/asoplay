"""
Прокси плеера, часть: запрос к источнику.

Автор: Чепела Даниэль Максимович.

_fetch — ресурс источника через прокси: проверки, заголовки, переходы; текст переписывается, медиа идёт потоком. Его
зовут маршруты, aksor и kodik — через модуль (player_fetch._fetch), так подмена в проверках доходит до всех. Обрыв
источника посреди тела — строка _log_stream_break без трассы: у текста — 502, у потока — UpstreamBodyBroke (breaks.py).
Загрузка документа кадра (frame, GET) — попытка вида плеера в окне самопроверки (selfcheck/window.py): сбой сети,
обрыв тела и 5xx — неудача, ответ до 400 — успех; 4xx, Refused и уход зрителя — не в счёт.
"""
from __future__ import annotations

import logging
from urllib.parse import urlparse

import httpx
from fastapi import HTTPException, Request
from fastapi.responses import RedirectResponse, Response, StreamingResponse

from core.classes import http_public, proxy_flow
from core.classes.adblock import engine as adblock
from core.functions import site_settings
from core.functions.player_hosts import is_disabled_player_url
from core.functions.selfcheck import window as selfcheck_window
from core.modules.player import client as player_client
from core.modules.player.ads import _strip_cvh_ads
from core.modules.player.breaks import UpstreamBodyBroke
from core.modules.player.content import _HLS_TYPE, _is_playlist, _looks_textual
from core.modules.player.dash import _DASH_TYPE, _dash_hint, _is_dash
from core.modules.player.frame import _player_off_frame
from core.modules.player.headers import _headers_for_upstream, _response_headers, _site_origin
from core.modules.player.kodik_quality import _highest_kodik_default
from core.modules.player.rewrite import _rewrite_body
from core.modules.player.urls import _ascii_url, _guess_base, _path_proxy_url, _valid_http_url, _without_query

log = logging.getLogger("asoplay.player_proxy")


async def _fetch(request: Request, url: str, base: str | None, *, frame: bool = False,
                 referer: str | None = None) -> Response:
    """Ресурс источника через прокси: проверки адреса, выключенных плееров и рекламы; заголовки к источнику; страница
    вне кадра — переход на /player/documents; текст переписывается, медиа идёт потоком."""
    if not _valid_http_url(url):
        raise HTTPException(400, "invalid player url")
    if is_disabled_player_url(url):
        raise HTTPException(403, "player disabled")
    document = frame and request.method == "GET"
    # Выключенный вид: документ кадра (Kodik идёт мимо /player/frame) — кадр ошибки, страница перейдёт к другой
    # озвучке; медиа и запросы плеера режет только выключение в панели — играющее автомат не рвёт (П18 §5)
    if document and site_settings.player_off(url):
        return _player_off_frame()
    if not document and site_settings.player_cut(url):
        raise HTTPException(403, "player disabled")
    blocked, reason = adblock.should_block(url)
    if blocked:
        log.info("player proxy blocked %s (%s)", urlparse(url).netloc, reason)
        return Response(status_code=204, headers={"Access-Control-Allow-Origin": "*"})

    body = await request.body() if request.method not in {"GET", "HEAD"} else None
    # Страницы и запросы с телом читаются целиком, медиа идёт потоком.
    stream = not frame and request.method in {"GET", "HEAD"}
    try:
        # Верхний запрос документа кадра (frame, GET) — без Referer и Origin, как у браузера в нашем кадре (headers.py)
        upstream = await player_client._send(
            request.method,
            _ascii_url(url),
            stream=stream,
            content=body,
            headers=_headers_for_upstream(request, url, base, referer, document=document),
        )
    except http_public.Refused as exc:
        raise HTTPException(403, "player host not allowed") from exc
    except httpx.HTTPError as exc:
        if document:
            selfcheck_window.document(url, False)
        player_client._log_upstream_failure(urlparse(url).netloc, f"{type(exc).__name__}: {_without_query(str(exc))}")
        raise HTTPException(502, "player_upstream_failed") from exc

    final_url = str(upstream.url)
    if is_disabled_player_url(final_url):
        await upstream.aclose()
        raise HTTPException(403, "player disabled")
    blocked, reason = adblock.should_block(final_url)
    if blocked:
        await upstream.aclose()
        log.info("player proxy blocked redirect %s (%s)", urlparse(final_url).netloc, reason)
        return Response(status_code=204, headers={"Access-Control-Allow-Origin": "*"})

    content_type = upstream.headers.get("content-type", "")
    if (not frame and request.method == "GET" and 200 <= upstream.status_code < 300
            and ("text/html" in content_type or "application/xhtml+xml" in content_type)):
        await upstream.aclose()
        return RedirectResponse(_path_proxy_url(final_url, final_url, document=True), status_code=307,
                                headers={"Cache-Control": "no-store", "Access-Control-Allow-Origin": "*"})
    headers = _response_headers(upstream, html_frame=frame, origin=_site_origin(request) if frame else "")
    rewrite_base = _guess_base(final_url, base) if frame else final_url

    if request.method == "HEAD":
        upstream_length = upstream.headers.get("content-length")
        if upstream_length:
            headers["Content-Length"] = upstream_length
        await upstream.aclose()
        return Response(
            status_code=upstream.status_code,
            media_type=content_type.split(";", 1)[0] or None,
            headers=headers,
        )

    if (frame or _looks_textual(content_type) or final_url.lower().endswith((".m3u8", ".m3u"))
            or _dash_hint(content_type, final_url)):
        try:
            content = await upstream.aread()
        except httpx.HTTPError as exc:
            # Тело читается целиком, ответ зрителю ещё не начат: обрыв — та же строка, что у потока, и 502
            player_client._log_stream_break(upstream.request.url.host,
                                            f"{type(exc).__name__} after {upstream.num_bytes_downloaded} bytes")
            if document:
                selfcheck_window.document(url, False)
            raise HTTPException(502, "player_upstream_failed") from exc
        finally:
            await upstream.aclose()
        if document:
            selfcheck_window.document(url, selfcheck_window.by_status(upstream.status_code))
        playlist = not frame and _is_playlist(content_type, final_url, content)
        dash = not frame and not playlist and _is_dash(content_type, final_url, content)
        content = _strip_cvh_ads(content, content_type, final_url)
        content = _highest_kodik_default(content, content_type, final_url)
        content = _rewrite_body(content, content_type, rewrite_base, frame=frame,
                                referer=base if base and _valid_http_url(base) else None)
        headers.pop("Content-Length", None)
        if urlparse(final_url).netloc.lower().endswith("player.cdnvideohub.com"):
            headers["Cache-Control"] = "no-store"
        media_type = content_type.split(";", 1)[0] or None
        if playlist or dash:
            # CDN Kodik отдаёт плейлисты как text/plain. В других местах Safari смотрит на .m3u8 в адресе;
            # у /player/proxy его нет, и встроенный плеер отказывался («Сервер с видео не отвечает»). Манифест DASH
            # у Aksor приходит как application/octet-stream — плееру нужен его тип.
            for key in [k for k in headers if k.lower() == "content-type"]:
                headers.pop(key)
            media_type = _HLS_TYPE if playlist else _DASH_TYPE
        return Response(
            content=content,
            status_code=upstream.status_code,
            media_type=media_type,
            headers=headers,
        )

    if stream:
        upstream_length = upstream.headers.get("content-length")
        if upstream_length:
            headers["Content-Length"] = upstream_length

        async def stream_body():
            """Тело источника кусками; соединение закрывается в конце или при обрыве. Исключение апстрима посреди тела —
            строкой в журнал (хост, сколько байт отдано, тип), без адреса, и UpstreamBodyBroke: начатый ответ иначе
            не кончить, а его запись uvicorn снимает фильтр (breaks.py). Уход зрителя — отмена, её не пишем. Байты —
            в скорость видео зрителей (core/classes/proxy_flow.py): по ней встаёт свой поиск опенинга."""
            sent = 0
            try:
                async for chunk in upstream.aiter_bytes():
                    sent += len(chunk)
                    proxy_flow.add(len(chunk))
                    yield chunk
            except httpx.HTTPError as exc:
                reason = f"{type(exc).__name__} after {sent} bytes"
                player_client._log_stream_break(upstream.request.url.host, reason)
                raise UpstreamBodyBroke(reason) from exc
            finally:
                await upstream.aclose()

        return StreamingResponse(
            stream_body(),
            status_code=upstream.status_code,
            media_type=content_type.split(";", 1)[0] or None,
            headers=headers,
        )

    content = _strip_cvh_ads(upstream.content, content_type, final_url)
    return Response(
        content=content,
        status_code=upstream.status_code,
        media_type=content_type.split(";", 1)[0] or None,
        headers=headers,
    )
