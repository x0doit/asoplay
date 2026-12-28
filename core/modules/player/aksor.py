"""
Прокси плеера, часть: плеер Aksor.

Автор: Чепела Даниэль Максимович.

Плеер Aksor — одностраничное приложение: номер видео он берёт из location.pathname по /video/<id> от корня. Поэтому
его документ лежит не на /player/documents/…, а прямо на /video/<id> нашего сайта — тем же путём кадра (песочница,
CSP, мост, адреса от страницы у источника). Менять путь через history.replaceState нельзя: Safari и все браузеры iOS
не дают это документу без своего origin, а кадр в песочнице именно такой. Перезагрузка внутри плеера приходит сюда же.

Путь /video/… у сайта — ещё и зеркало Kodik (kodik.py): у Kodik там три сегмента (/video/<номер>/<хэш>/<качество>),
у Aksor — один.
"""
from __future__ import annotations

import re
from urllib.parse import urlsplit

from fastapi import Request
from fastapi.responses import Response

from core.modules.player import fetch as player_fetch

_AKSOR_HOST = "player.aksor.tv"
# Номер видео: латиница, цифры, «_» и «-», до 64 знаков (у плеера — 32 hex); в конце может быть «/»
_VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{1,64}/?")


def aksor_video_path(url: str) -> str | None:
    """Путь кадра на нашем сайте для страницы плеера Aksor https://player.aksor.tv/video/<id>: /video/<id> с query;
    другой адрес — None."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return None
    if parts.scheme != "https" or (parts.hostname or "").lower() != _AKSOR_HOST or parts.username or parts.password:
        return None
    if not parts.path.startswith("/video/") or not _VIDEO_ID.fullmatch(parts.path[len("/video/"):]):
        return None
    return parts.path + (f"?{parts.query}" if parts.query else "")


def is_aksor_video(rest: str) -> bool:
    """Хвост пути /video/… — номер видео Aksor (один сегмент), а не страница Kodik."""
    return _VIDEO_ID.fullmatch(rest) is not None


async def aksor_document(request: Request, rest: str) -> Response:
    """Документ плеера Aksor для /video/<id> нашего сайта: страница https://player.aksor.tv/video/<id> с той же query —
    через прокси как кадр, без кеша."""
    url = f"https://{_AKSOR_HOST}/video/{rest}"
    if request.url.query:
        url += f"?{request.url.query}"
    response = await player_fetch._fetch(request, url, url, frame=True)
    response.headers["Cache-Control"] = "no-store"
    return response
