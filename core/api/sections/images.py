"""
Картинки сайта: /proxy/img — картинка с хоста каталога или из панели, из хранилища на диске.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Адрес проверяется по хостам каталога и панели (core/functions/image_hosts.py), картинка берётся из хранилища или
закачивается туда (core/classes/image_proxy.py). Файл отдаёт nginx по X-Accel-Redirect (AV_IMG_ACCEL=1; внутренняя
location /_asoplay_img/ сама ставит кеш на год, CSP и nosniff — кеш только на удачный ответ, чтобы её 404 не
запомнился), без nginx — само приложение. Кеш браузера — год: новый адрес — новая картинка; ошибки и картинка, чья
строка в базе не записалась (файла нет — байты этому ответу), не кешируются. Каждый ответ отмечает показ
(core/functions/image_upkeep.py). HEAD — та же проверка картинки без тела.
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response

from core.classes import image_proxy
from core.config import config
from core.functions import image_hosts, image_upkeep, rate_limit, site_settings

router = APIRouter()

ACCEL_PREFIX = "/_asoplay_img/"
# Промахи хранилища на посетителя: каждый — выборка наверх, поэтому их число ограничено
_IMG_MISSES = rate_limit.SlidingWindow(limit=240, window=60)
# Картинка не исполняется как страница, даже если хост отдал SVG со скриптом, и браузер не угадывает её тип
_IMG_HEADERS = {
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    "X-Content-Type-Options": "nosniff",
}


def _miss_budget(ip: str):
    """Можно ли посетителю начать ещё одну выборку наверх: 0 — да (и засчитать), иначе — через сколько секунд."""
    def take() -> int:
        """Засчитать промах, если предел не исчерпан."""
        wait = _IMG_MISSES.retry_after(ip)
        if not wait:
            _IMG_MISSES.hit(ip)
        return wait
    return take


def _fail(status: int, detail: str, **headers: str) -> HTTPException:
    """Ошибка /proxy/img: её браузер не кеширует."""
    return HTTPException(status, detail, headers={"Cache-Control": "no-store", **headers})


@router.api_route("/proxy/img", methods=["GET", "HEAD"])
async def proxy_img(request: Request, url: str = Query(...)):
    """Картинка с хоста каталога или из панели — из хранилища или закачкой туда; хост из панели с via "vpn" — через
    мост. Неразборчивый адрес — 400, чужой хост, порт, IP или перенаправление на них — 403; промахи посетителя
    кончились — 429, все места выборок заняты — 503; хост не отдал растровую картинку — его код или 502."""
    hosts = site_settings.img_hosts()
    refusal = image_hosts.url_refusal(url, hosts)
    if refusal:
        raise _fail(400 if refusal == "bad url" else 403, refusal)
    entry = image_hosts.entry_for(image_hosts.url_host(url), hosts) or ""
    visitor = rate_limit.visitor_key(rate_limit.client_ip(request))
    try:
        stored = await image_proxy.fetch(
            url, allowed=lambda target: image_hosts.url_refusal(target, hosts) is None,
            via=site_settings.proxy_via(entry), key=entry, take=_miss_budget(visitor), visitor=visitor,
        )
    except image_proxy.Busy as exc:
        raise _fail(exc.status, "busy", **{"Retry-After": str(exc.retry_after)}) from exc
    except image_proxy.Refused as exc:
        raise _fail(403, "host not allowed") from exc
    except image_proxy.Failed as exc:
        raise _fail(exc.status, "img upstream status") from exc
    if stored.path is None:  # строка не записалась: файла нет, байты — только этому ответу
        return Response(stored.content, media_type=stored.content_type,
                        headers={**_IMG_HEADERS, "Cache-Control": "no-store"})
    image_upkeep.shown(stored.key)
    if config.img_accel():
        target = ACCEL_PREFIX + stored.path.relative_to(config.img_dir()).as_posix()
        return Response(media_type=stored.content_type, headers={"X-Accel-Redirect": target})
    return FileResponse(stored.path, media_type=stored.content_type, headers=_IMG_HEADERS)
