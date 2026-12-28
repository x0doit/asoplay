"""
Прокси плеера, часть: кадры из темы.

Автор: Чепела Даниэль Максимович.

Тексты design/EDDAS/player читаются при запуске, шапка с автором срезается. Из них — чистый кадр с видео, кадр с
сообщением об ошибке и мост, который встраивается в страницы кадра. Там же — hls.js (vendor/hls) для чистого кадра;
его отдаёт /player/hls.js (routes.py). Тот же чистый кадр с плеером библиотеки AsoPlayer — frame_lib.py: просят его
меткой p=1, а прежний кадр без неё — байт в байт до шага C переноса.
"""
from __future__ import annotations

import hashlib
import html
import json
import re
from urllib.parse import urlsplit

from fastapi.responses import Response

from core.config import config
from core.modules import title_render
from core.modules.player import frame_lib
from core.modules.player.headers import _FRAME_SANDBOX
from core.modules.player.urls import _PROXY_VERSION, _is_alloha_base, _is_kodik_base, _proxy_url

_KODIK_SKIN_CSS = config.PLAYER_DIR / "kodik-skin.css"
# hls.js 1.7.5 (Apache-2.0; vendor — вне git, в выкладке есть) — кадру, где браузер сам не играет HLS. Адрес — с версией
# по содержимому, ответ кешируется на год; файла нет — кадр, как прежде, говорит, что поток в этом браузере не сыграть
_HLS_FILE = config.PLAYER_DIR / "vendor" / "hls" / "hls.min.js"
_HLS_JS = _HLS_FILE.read_bytes() if _HLS_FILE.is_file() else b""
_HLS_VERSION = hashlib.sha256(_HLS_JS).hexdigest()[:12] if _HLS_JS else ""
_HLS_URL = f"/player/hls.js?v={_HLS_VERSION}" if _HLS_JS else ""
_SLOT = re.compile(r"@@(\w+)@@")
_AUTHOR = "Автор: Чепела Даниэль Максимович."


def _text(name: str) -> str:
    """Текст файла из design/EDDAS/player без шапки-комментария с автором: она для читателя, в ответ не идёт.

    Шапка должна быть ровно одна и в начале файла. Нет её или их две — ошибка при запуске, а не лишний текст в ответе.
    """
    raw = (config.PLAYER_DIR / name).read_text(encoding="utf-8")
    end = "*/\n" if raw.startswith("/*") else "-->\n" if raw.startswith("<!--") else ""
    if not end or end not in raw:
        raise RuntimeError(f"design/EDDAS/player/{name}: в начале нет шапки-комментария")
    cut = raw.index(end) + len(end)
    if _AUTHOR not in raw[:cut] or _AUTHOR in raw[cut:]:
        raise RuntimeError(f"design/EDDAS/player/{name}: шапка с автором должна быть ровно одна, в начале")
    return raw[cut:]


def _template(name: str, slots: set[str], **parts: tuple[str, ...]) -> str:
    """Шаблон кадра: файл, в чьи места @@часть@@ вставлены склеенные части; в итоге — ровно места slots."""
    out = _text(name)
    for slot, files in parts.items():
        out = out.replace(f"@@{slot}@@", "".join(_text(f) for f in files), 1)
    found = set(_SLOT.findall(out))
    if found != slots:
        raise RuntimeError(f"design/EDDAS/player/{name}: места {sorted(found)}, ждали {sorted(slots)}")
    return out


def _fill(template: str, **values: str) -> str:
    """Подстановка в один проход, как у f-string: вставленные значения повторно не просматриваются."""
    return _SLOT.sub(lambda m: values[m.group(1)], template)


_FRAME_PAGE = _template("frame.html", {"safe_id", "proxied_src", "poster_attr", "sources_json", "hls_only",
                                      "hls_src", "direct_json", "page_origins"},
                        frame_js=("frame/01-player.js", "frame/02-controls.js", "frame/02-events.js",
                                  "frame/03-tip.js", "frame/03-speed.js", "frame/03-phone.js", "frame/04-recover.js",
                                  "frame/04-hls.js", "frame/04-direct.js", "frame/05-page.js"))
_BRIDGE_PAGE = _template("bridge.html", {"kodik_skin", "base_js", "is_kodik_js", "is_alloha_js", "proxy_version",
                                        "skips_js"},
                         bridge_js=("bridge/01-shield.js", "bridge/02-urls.js", "bridge/03-network.js",
                                    "bridge/04-dom.js", "bridge/05-kodik.js", "bridge/06-marks.js"))
_ERROR_PAGE = _template("error.html", {"message", "reason"})
# Почему кадр не играет — кадр ошибки говорит странице (asoplay:frame-error): видео нет, не загрузилось, плеер не
# поддерживается, вид плеера выключен (в панели или автоматом самопроверки). Страница по ней идёт к следующей озвучке
# или источнику
_ERROR_REASONS = ("not_found", "load_failed", "unsupported", "player_off")
_SHIELD_LOGGER_JS = _text("shield.js")


def _cvh_error_frame(message: str, reason: str, status_code: int = 200) -> Response:
    """Кадр с сообщением вместо плеера, без кеша; reason — почему (_ERROR_REASONS, другое — ValueError), его кадр
    шлёт странице (asoplay:frame-error); status_code — код ответа (отказ входа кадра — 403)."""
    if reason not in _ERROR_REASONS:
        raise ValueError(f"unknown frame error reason: {reason}")
    safe = html.escape(message, quote=True)
    body = _fill(_ERROR_PAGE, message=safe, reason=reason)
    return Response(body, status_code=status_code, media_type="text/html", headers={"Cache-Control": "no-store"})


def _player_off_frame() -> Response:
    """Кадр ошибки выключенного вида плеера (player_off, 403): кадр и документ Kodik — страница перейдёт дальше."""
    return _cvh_error_frame("Плеер выключен", "player_off", status_code=403)


def _cdn_source(url: str) -> str:
    """Источник CSP для потока напрямую: соседние серверы того же CDN (p12.cdn.example — *.cdn.example), у хоста из двух
    частей — он сам."""
    host = urlsplit(url).hostname or ""
    labels = host.split(".")
    return " https://" + ("*." + ".".join(labels[1:]) if len(labels) > 2 else host)


def _old_frame_body(source_items: list[dict[str, str]], poster_url: str, base_url: str, *, element_id: str,
                    page_origins: list[str] | None, hls_only: bool, direct: bool, expires_in: int,
                    marks: dict | None) -> str:
    """Документ прежнего кадра (frame.html и части frame/) — до шага C переноса на библиотеку (frame_lib.py)."""
    proxied_src = html.escape(source_items[0]["url"] if source_items else "", quote=True)
    safe_id = html.escape(element_id, quote=True)
    proxied_poster = html.escape(_proxy_url(poster_url, base_url), quote=True) if poster_url else ""
    poster_attr = f' poster="{proxied_poster}"' if proxied_poster else ""
    # JSON внутри <script> — через title_render.script_json: < > & и U+2028/U+2029 экранами, тег изнутри не закрыть
    sources_json = title_render.script_json(source_items, compact=True)
    # Адреса страниц сайта: только от них кадр принимает перемотку и полный экран (чат серии)
    origins_json = title_render.script_json(page_origins or [])
    return _fill(_FRAME_PAGE, safe_id=safe_id, proxied_src=proxied_src, poster_attr=poster_attr,
                 sources_json=sources_json, hls_only="true" if hls_only else "false",
                 hls_src=title_render.script_json(_HLS_URL), page_origins=origins_json,
                 direct_json=title_render.script_json({"expiresIn": expires_in, "marks": marks} if direct else None,
                                                      compact=True))


def _clean_video_frame(
    source_url: str,
    base_url: str,
    poster_url: str = "",
    *,
    element_id: str = "av-clean-video",
    sources: list[dict[str, str]] | None = None,
    page_origins: list[str] | None = None,
    direct: bool = False,
    expires_in: int = 0,
    marks: dict | None = None,
    library: bool = False,
) -> Response:
    """Чистый кадр AsoPlay с видео: источники и постер через прокси, адреса страниц сайта для перемотки и полного
    экрана, своя CSP с песочницей. direct (Kodik в нашем кадре, kodik_own.py) — видео напрямую с CDN, у источника
    запасной адрес через прокси (proxy, пометка from=direct), CDN — в CSP; кадру — срок ссылок в секундах (expires_in,
    0 — неизвестен) и своя разметка кнопок (marks — kodik_marks.find). library — кадр библиотеки AsoPlayer с теми же
    данными (frame_lib.py; просят его меткой p=1 — frame_lib.asked), иначе прежний кадр."""
    source_items: list[dict[str, str]] = []
    seen_urls: set[str] = set()
    for item in sources or []:
        raw_url = str(item.get("url") or "").strip()
        if not raw_url or raw_url in seen_urls:
            continue
        seen_urls.add(raw_url)
        entry = {"label": str(item.get("label") or "Auto"), "url": _proxy_url(raw_url, base_url)}
        if direct:
            entry = {"label": entry["label"], "url": raw_url, "proxy": entry["url"] + "&from=direct"}
        source_items.append(entry)
    if not source_items and source_url:
        seen_urls.add(source_url)
        source_items.append({"label": "Auto", "url": _proxy_url(source_url, base_url)})
    # Только HLS: где браузер сам его не играет, кадр берёт hls.js (_HLS_URL); нет и его — скажет об этом, а не будет
    # молчать
    hls_only = bool(seen_urls) and all(urlsplit(url).path.lower().endswith(".m3u8") for url in seen_urls)

    if library:
        poster = _proxy_url(poster_url, base_url) if poster_url else ""
        body = frame_lib.library_page(source_items, hls_only=hls_only, poster=poster, origins=page_origins or [],
                                      hls_url=_HLS_URL, expires_in=expires_in, marks=marks, direct=direct)
    else:
        body = _old_frame_body(source_items, poster_url, base_url, element_id=element_id, page_origins=page_origins,
                               hls_only=hls_only, direct=direct, expires_in=expires_in, marks=marks)
    # Поток напрямую: CDN — с соседними серверами (CDN Kodik переводит на соседний pNN), у hls.js он ещё и в connect-src
    cdn = "".join(sorted({_cdn_source(url) for url in seen_urls})) if direct else ""
    # Скрипты нашего адреса — hls.js, worker-src blob: — его разбор потока (Web Worker из blob:). Origin кадра в
    # песочнице пустой: 'self' Chrome и Firefox сверяют по адресу ответа, а Safari hls.js не грузит — HLS у него свой
    headers = {
        "Cache-Control": "no-store",
        "Content-Security-Policy": (
            "default-src 'self' data: blob:; "
            "script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; worker-src blob:; "
            f"img-src 'self' data: blob:; media-src 'self' data: blob:{cdn}; "
            f"connect-src 'self'{cdn}; object-src 'none'; base-uri 'none'; form-action 'none'; {_FRAME_SANDBOX}"
        ),
    }
    return Response(body, media_type="text/html", headers=headers)


def _bridge_script(base: str, marks: dict | None = None) -> str:
    """Мост в кадр — защита и переписывание адресов в браузере: адрес страницы, признаки Kodik и Alloha, у Kodik — ещё
    его оформление и своя разметка кнопок документа (marks — kodik_marks.find; нет — null, у прочих — всегда null)."""
    base_js = title_render.script_json(base)  # адрес — внутри <script>: «</script>» в нём остаётся текстом
    is_kodik_js = json.dumps(_is_kodik_base(base))
    is_alloha_js = json.dumps(_is_alloha_base(base))
    kodik_skin = (
        f'<link rel="stylesheet" href="/player/kodik-skin.css?v={_PROXY_VERSION}">\n'
        if _is_kodik_base(base) else ""
    )
    skips_js = title_render.script_json(marks if _is_kodik_base(base) else None, compact=True)
    return _fill(_BRIDGE_PAGE, kodik_skin=kodik_skin, base_js=base_js, is_kodik_js=is_kodik_js,
                 is_alloha_js=is_alloha_js, proxy_version=_PROXY_VERSION, skips_js=skips_js)
