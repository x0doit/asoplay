"""
Прокси плеера, часть: кадр библиотеки AsoPlayer — тот же чистый кадр, что в frame.py, но плеер в нём — сборка
библиотеки (design/EDDAS/player/vendor/asoplayer/frame.html: вне git, в выкладку — из рабочей копии, как hls.js; что
это и откуда — SOURCE.txt рядом), со страницей он говорит протоколом v1 (AsoPlayer.connect, js/player/remote.js).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Какой кадр отдать, решает адрес: с меткой p=1 — кадр библиотеки (её ставит страница с js/player/remote.js, и при
пересоздании кадра тоже), без неё — прежний, байт в байт: вкладки, открытые до выпуска страницы, понимают только
прежний. Сборки на сервере нет (кадра или модуля страницы js/vendor/asoplayer/asoplayer.js: без него страница кадр
не услышит) — прежний кадр и с меткой: новая страница понимает оба (какой пришёл, узнаёт по первому сообщению
кадра). Метка — наша: к Kodik она не уходит (kodik.py), а адрес кадра для разметки другой озвучки
(kodik_foreign.py) сверяется без неё. Настройки кадру — JSON в его <script id="asoplayer-config"> (это место в сборке
ровно одно, иначе ошибка при запуске): источники, обложка, hls.js, срок ссылок, адреса страниц сайта и hostData со
своей разметкой кнопок потока. Заголовки и CSP — у frame.py, те же, что у прежнего кадра.
"""
from __future__ import annotations

from core.config import config
from core.modules import title_render

MARK = "p=1"  # метка адреса кадра: кадр библиотеки
_LIB_FILE = config.PLAYER_DIR / "vendor" / "asoplayer" / "frame.html"
_CONFIG_SLOT = '<script type="application/json" id="asoplayer-config">{}</script>'
_LIB_MODULE = config.PLAYER_DIR.parent / "js" / "vendor" / "asoplayer" / "asoplayer.js"
_LIB_PAGE = _LIB_FILE.read_text(encoding="utf-8") if _LIB_FILE.is_file() and _LIB_MODULE.is_file() else ""
if _LIB_PAGE and _LIB_PAGE.count(_CONFIG_SLOT) != 1:
    raise RuntimeError("design/EDDAS/player/vendor/asoplayer/frame.html: места настроек кадра нет или их несколько")


def asked(request) -> bool:
    """Страница просит кадр библиотеки (метка p=1 в адресе), и сборка на сервере есть."""
    return bool(_LIB_PAGE) and request.query_params.get("p") == "1"


def without_mark(query: str) -> str:
    """Строка параметров адреса без метки p=1: прочие — как были, в том же порядке и той же записи."""
    return "&".join(part for part in query.split("&") if part and part != MARK)


def library_page(sources: list[dict[str, str]], *, hls_only: bool, poster: str, origins: list[str], hls_url: str,
                 expires_in: int = 0, marks: dict | None = None, direct: bool = False) -> str:
    """Документ кадра библиотеки. sources — источники прежнего кадра (label, url и, у потока напрямую, proxy —
    запасной адрес через прокси); hls_only — все источники HLS: им тип hls (адрес прокси .m3u8 не кончается), и
    там, где браузер сам HLS не играет, кадр возьмёт hls.js с hls_url; poster — адрес обложки через прокси или
    пусто; origins — адреса страниц сайта: только им кадр отвечает. У потока напрямую (direct) — срок ссылок в
    секундах (0 — неизвестен) и своя разметка кнопок (marks) в hostData: страница получит её в ready."""
    if not _LIB_PAGE:
        raise RuntimeError("кадра библиотеки на сервере нет: зовите library_page() только после asked()")
    items = []
    for item in sources:
        entry = {"url": item["url"], "label": item["label"]}
        if hls_only:
            entry["type"] = "hls"
        if item.get("proxy"):
            entry["backup"] = item["proxy"]
        items.append(entry)
    # crossorigin — как у прежнего кадра: снимок кадра видео с другого адреса; весь экран и меню — у страницы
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
