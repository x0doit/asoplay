"""
Прокси плеера, часть: зеркала Kodik.

Автор: Чепела Даниэль Максимович.

kodik_router — страницы Kodik /season/, /serial/, /episode/, /seria/, /video/, /uv/ в прежнем порядке, через прокси
как кадр; документ при своём плеере — наш кадр с его потоком (kodik_own.py), не вышло — кадр Kodik, как раньше.
/video/<id> одним сегментом — документ плеера Aksor (aksor.py). Заявленный краулер — 403 до запроса к Kodik
(core/functions/crawlers.py): страница тайтла открывает эти кадры прямо по этим адресам.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request

from core.functions import crawlers
from core.modules.player import aksor as player_aksor, fetch as player_fetch, frame_lib, kodik_own

kodik_router = APIRouter(dependencies=[Depends(crawlers.refuse)])


async def _kodik_mirror(request: Request, kind: str, rest: str):
    """Страница Kodik /kind/rest с query — через прокси как кадр; документ (GET) при своём плеере — наш кадр."""
    if not rest:
        raise HTTPException(404)
    query = frame_lib.without_mark(request.url.query)  # p=1 — метка кадра библиотеки: к Kodik не уходит
    original = f"https://kodikplayer.com/{kind}/{rest}"
    if query:
        original += f"?{query}"
    if request.method == "GET":
        own = await kodik_own.frame(request, original)
        if own is not None:
            return own
    return await player_fetch._fetch(request, original, original, frame=True)


@kodik_router.api_route("/season/{rest:path}", methods=["GET", "POST", "HEAD", "OPTIONS"])
async def kodik_season(request: Request, rest: str):
    """Зеркало Kodik: /season/…."""
    return await _kodik_mirror(request, "season", rest)


@kodik_router.api_route("/serial/{rest:path}", methods=["GET", "POST", "HEAD", "OPTIONS"])
async def kodik_serial(request: Request, rest: str):
    """Зеркало Kodik: /serial/…."""
    return await _kodik_mirror(request, "serial", rest)


@kodik_router.api_route("/episode/{rest:path}", methods=["GET", "POST", "HEAD", "OPTIONS"])
async def kodik_episode(request: Request, rest: str):
    """Зеркало Kodik: /episode/…."""
    return await _kodik_mirror(request, "episode", rest)


@kodik_router.api_route("/seria/{rest:path}", methods=["GET", "POST", "HEAD", "OPTIONS"])
async def kodik_seria(request: Request, rest: str):
    """Зеркало Kodik: /seria/…."""
    return await _kodik_mirror(request, "seria", rest)


@kodik_router.api_route("/video/{rest:path}", methods=["GET", "POST", "HEAD", "OPTIONS"])
async def kodik_video(request: Request, rest: str):
    """Зеркало Kodik: /video/…; GET и HEAD одного сегмента (/video/<id>) — документ плеера Aksor."""
    if request.method in {"GET", "HEAD"} and player_aksor.is_aksor_video(rest):
        return await player_aksor.aksor_document(request, rest)
    return await _kodik_mirror(request, "video", rest)


@kodik_router.api_route("/uv/{rest:path}", methods=["GET", "POST", "HEAD", "OPTIONS"])
async def kodik_uv(request: Request, rest: str):
    """Зеркало Kodik: /uv/…."""
    return await _kodik_mirror(request, "uv", rest)
