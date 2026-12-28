"""
Прокси плеера, часть: чистый кадр с видео — кадр библиотеки AsoPlayer: сборка библиотеки
(design/EDDAS/player/vendor/asoplayer/frame.html: вне git, в выкладку — из рабочей копии, как hls.js; что это и
откуда — SOURCE.txt рядом), со страницей он говорит протоколом v1 (AsoPlayer.connect, js/player/remote.js).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Кадр библиотеки отдаётся по метке p=1 в адресе (asked): её ставит страница с js/player/remote.js, и при
пересоздании кадра тоже. Без метки просит вкладка, открытая до перехода на библиотеку: она ждёт сообщений прежнего
кадра и кадр библиотеки не услышит, ей — кадр с просьбой обновить страницу (frame.py). Метка — наша: к Kodik она не
уходит (kodik.py), а адрес кадра для разметки другой озвучки (kodik_foreign.py) сверяется без неё. Сборки на сервере
нет (кадра или модуля страницы js/vendor/asoplayer/asoplayer.js: без него страница кадр не услышит) — при запуске
строка в журнале, а наш кадр отвечает кадром ошибки (frame.py): страница идёт к следующей озвучке или источнику.
Настройки кадру — JSON в его <script id="asoplayer-config"> (это место в сборке ровно одно, иначе ошибка при
запуске): источники, обложка, hls.js, срок ссылок, адреса страниц сайта и hostData со своей разметкой кнопок потока.
Заголовки и CSP — у frame.py.
"""
from __future__ import annotations

import logging

from core.config import config
from core.modules import title_render

log = logging.getLogger("asoplay.player_proxy")
MARK = "p=1"  # метка адреса кадра: страница знает кадр библиотеки
_LIB_FILE = config.PLAYER_DIR / "vendor" / "asoplayer" / "frame.html"
_CONFIG_SLOT = '<script type="application/json" id="asoplayer-config">{}</script>'
_LIB_MODULE = config.PLAYER_DIR.parent / "js" / "vendor" / "asoplayer" / "asoplayer.js"
_LIB_PAGE = _LIB_FILE.read_text(encoding="utf-8") if _LIB_FILE.is_file() and _LIB_MODULE.is_file() else ""
if _LIB_PAGE and _LIB_PAGE.count(_CONFIG_SLOT) != 1:
    raise RuntimeError("design/EDDAS/player/vendor/asoplayer/frame.html: места настроек кадра нет или их несколько")
if not _LIB_PAGE:
    log.error("AsoPlayer build is missing (player/vendor/asoplayer/frame.html or js/vendor/asoplayer/asoplayer.js): "
              "our player frame answers with the error frame")


def available() -> bool:
    """Сборка библиотеки на сервере есть: кадр с видео можно отдать."""
    return bool(_LIB_PAGE)


def asked(request) -> bool:
    """Страница знает кадр библиотеки: метка p=1 в адресе кадра. Без запроса (request=None) кадр строят только
    проверки, метки у них нет."""
    params = getattr(request, "query_params", None)
    return bool(params) and params.get("p") == "1"


def without_mark(query: str) -> str:
    """Строка параметров адреса без метки p=1: прочие — как были, в том же порядке и той же записи."""
    return "&".join(part for part in query.split("&") if part and part != MARK)


def library_page(sources: list[dict[str, str]], *, hls_only: bool, poster: str, origins: list[str], hls_url: str,
                 expires_in: int = 0, marks: dict | None = None, direct: bool = False) -> str:
    """Документ кадра библиотеки. sources — источники (label, url и, у потока напрямую, proxy — запасной адрес через
    прокси); hls_only — все источники HLS: им тип hls (адрес прокси .m3u8 не кончается), и там, где браузер сам HLS
    не играет, кадр возьмёт hls.js с hls_url; poster — адрес обложки через прокси или пусто; origins — адреса страниц
    сайта: только им кадр отвечает. У потока напрямую (direct) — срок ссылок в секундах (0 — неизвестен) и своя
    разметка кнопок (marks) в hostData: страница получит её в ready."""
    if not _LIB_PAGE:
        raise RuntimeError("кадра библиотеки на сервере нет: зовите library_page() только после available()")
    items = []
    for item in sources:
        entry = {"url": item["url"], "label": item["label"]}
        if hls_only:
            entry["type"] = "hls"
        if item.get("proxy"):
            entry["backup"] = item["proxy"]
        items.append(entry)
    # crossorigin — снимок кадра видео с другого адреса; весь экран и меню — у страницы
    settings: dict = {"sources": items, "crossorigin": "anonymous", "fullscreen": "host", "contextmenu": "host",
                      "origins": origins}
    if poster:
        settings["poster"] = poster
    if hls_url:
        settings["hls"] = {"url": hls_url}
    if direct:
        settings["expiresIn"] = expires_in
        settings["hostData"] = {"marks": marks}
    # JSON внутри <script> — через title_render.script_json: < > & и U+2028/U+2029 экранами, тег изнутри не закрыть
    filled = _CONFIG_SLOT.replace("{}", title_render.script_json(settings, compact=True))
    return _LIB_PAGE.replace(_CONFIG_SLOT, filled, 1)
