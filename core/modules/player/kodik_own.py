"""
Прокси плеера, часть: Kodik в нашем кадре — свой плеер AsoPlay вместо кадра Kodik.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Зеркало Kodik (kodik.py) спрашивает здесь кадр на GET документа. Свой плеер включён в панели (функция kodik_own), вид
kodik не выключен, часть кода вне репозитория есть (kodik_closed.py), документ Kodik пришёл, а ссылки по качествам
нашлись не дольше WAIT — чистый кадр (frame.py, direct): качества от старшего, видео напрямую с CDN Kodik, у
каждого источника запасной адрес через /player/proxy с пометкой from=direct — переход на него идёт строкой в журнал,
не чаще строки в минуту на хост (fallback_seen); срок ссылок — остаток в секундах по часам сервера; своя разметка
кнопок документа (kodik_marks.find с отрезками без вида) — кадру, он отдаст её странице. Иначе — None, и зеркало
отдаёт кадр Kodik, как раньше: сбой документа тот кадр спросит и учтёт сам. Дольше WAIT зритель пустой кадр не
смотрит: загрузка ссылок у части одна на документ и по сроку кадра не обрывается — следующий кадр той серии
возьмёт её итог. Удачный кадр — успех документа в окне самопроверки, как у кадра Kodik.
"""
from __future__ import annotations

import asyncio
import time
from urllib.parse import urlsplit

import httpx
from fastapi import Request, Response

from core.classes import http_public
from core.functions import player_hosts, site_settings
from core.functions.selfcheck import window as selfcheck_window
from core.modules.player import client as player_client, frame_lib, kodik_closed, kodik_marks
from core.modules.player.content import _decode_text
from core.modules.player.frame import _clean_video_frame
from core.modules.player.headers import _headers_for_upstream, _page_origins

FEATURE = "kodik_own"
WAIT = 10.0  # сколько кадр ждёт ссылок, с: у части свой срок — 20 с, столько зритель ждать не должен


def _on() -> bool:
    """Свой плеер включён в панели; не решено — нет (feature() о незнакомом имени сказал бы «да»)."""
    return bool(site_settings.state.settings.features.get(FEATURE, False))


async def frame(request: Request, url: str) -> Response | None:
    """Чистый кадр с потоком Kodik по адресу его документа url или None — тогда кадр Kodik, как раньше."""
    if not _on() or site_settings.player_off(url) or not kodik_closed.ready():
        return None
    try:
        document = await player_client._send("GET", url,
                                             headers=_headers_for_upstream(request, url, url, document=True))
    except (httpx.HTTPError, http_public.Refused):
        return None
    if document.status_code != 200:
        return None
    text = _decode_text(document)
    try:
        found = await asyncio.wait_for(kodik_closed.stream(str(document.url), text), WAIT)
    except asyncio.TimeoutError:
        return None
    if found is None:
        return None
    qualities = found["qualities"]
    sources = [{"label": f"{height}p", "url": qualities[height]} for height in sorted(qualities, reverse=True)]
    left = int(found["expires_at"] - time.time()) if found["expires_at"] else 0
    selfcheck_window.document(url, True)
    return _clean_video_frame(sources[0]["url"], sources[0]["url"], element_id="av-kodik-video", sources=sources,
                              page_origins=_page_origins(request), direct=True, expires_in=max(left, 0),
                              marks=kodik_marks.find(text, skips=True), library=frame_lib.asked(request))


def fallback_seen(request: Request, url: str) -> None:
    """Запрос /player/proxy с пометкой from=direct к хосту вида kodik — кадр ушёл с CDN на запасной путь: строка в
    журнал с хостом, без ссылки (подписанные ссылки в журнал не идут). Строки пишет client._log_direct_fallback: не
    больше одной в минуту на хост, остальные засчитываются в следующую — свой плеер браузера просит источник дважды.
    Зовётся до проверок прокси, поэтому другой хост с той же пометкой строки не пишет."""
    if request.query_params.get("from") == "direct" and player_hosts.player_kind(url) == "kodik":
        player_client._log_direct_fallback(urlsplit(url).hostname or "", "from=direct")
