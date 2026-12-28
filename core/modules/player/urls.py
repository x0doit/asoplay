"""
Прокси плеера, часть: адреса.

Автор: Чепела Даниэль Максимович.

Годен ли адрес, его начало и вид для заголовков; адреса через /player/proxy, /player/modules и /player/documents;
версия прокси в адресах; признаки хостов Kodik и Alloha; адреса в тексте ошибки без query.
"""
from __future__ import annotations

import html
import re
from urllib.parse import quote, urljoin, urlparse, urlsplit, urlunsplit

_PROXY_VERSION = "20261029-player39"

# Адрес в тексте ошибки httpx (например, Location в «bad redirect») — до хоста и пути: в query бывают токены плеера.
# Схема — буква и знаки [a-z0-9+.-] перед «://» (re.I), путь — до пробела, кавычки, ? или #, хвост ?… или #… — до пробела
# или кавычки. Одиночные знаки проверяются теми же классами re: так регистр Юникода (U+017F — длинное s, U+212A — знак кельвина) тот же, что у выражения
_SCHEME_CHAR = re.compile(r"[a-z0-9+.-]", re.I)
_SCHEME_LETTER = re.compile(r"[a-z]", re.I)
_PATH_END = re.compile(r"[\s'\"?#]")
_TAIL_END = re.compile(r"[\s'\"]")


def _without_query(text: str) -> str:
    """Текст ошибки для журнала: у адресов в нём срезаны query и фрагмент. Ровно как прежнее
    re.sub(r"([a-z][a-z0-9+.-]*://[^\\s'\\"?#]*)[?#][^\\s'\\"]*", r"\\1", text, flags=re.I), но проходом вперёд: у
    выражения длинная серия букв без «://» и повтор «a://b://…» без ? и # давали квадратичное время.

    Совпадение возможно, только если «://» стоит сразу за серией знаков схемы; начало — первая буква серии. Путь —
    вся серия до пробела, кавычки, ? или #: если там не ? и не #, неудача общая для всех «://» до конца пути."""
    out: list[str] = []
    last = pos = 0
    while (sep := text.find("://", pos)) >= 0:
        start = sep
        while start > pos and _SCHEME_CHAR.match(text, start - 1):
            start -= 1
        if _SCHEME_LETTER.search(text, start, sep) is None:
            pos = sep + 1                                # у этого «://» нет схемы с буквы
            continue
        path = _PATH_END.search(text, sep + 3)
        if path is None:
            break                                        # путь до конца текста: ни ?, ни # дальше нет
        if text[path.start()] not in "?#":
            pos = path.start()                           # тот же конец пути у всех «://» до него — к нему
            continue
        tail = _TAIL_END.search(text, path.start() + 1)
        out.append(text[last:path.start()])
        last = pos = tail.start() if tail else len(text)
    out.append(text[last:])
    return "".join(out)


def _valid_http_url(url: str) -> bool:
    """Адрес http или https с хостом; неразбираемый — нет."""
    try:
        parsed = urlparse(url)
    except Exception:
        return False
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def _origin(url: str) -> str:
    """Начало адреса: схема, хост и слеш."""
    parsed = urlparse(url)
    return f"{parsed.scheme}://{parsed.netloc}/"


def _ascii_url(url: str) -> str:
    """Адрес, годный для заголовков и запроса, без раскодирования уже экранированных байтов."""
    try:
        parts = urlsplit(url)
        netloc = parts.netloc.encode("idna").decode("ascii")
        path = quote(parts.path, safe="/:%@!$&'()*+,;=-._~%")
        query = quote(parts.query, safe="=&?/:@!$'()*+,;=-._~%+")
        fragment = quote(parts.fragment, safe="=&?/:@!$'()*+,;=-._~%+")
        return urlunsplit((parts.scheme, netloc, path, query, fragment))
    except Exception:
        return url.encode("ascii", errors="ignore").decode("ascii")


def _proxy_url(url: str, base: str | None = None) -> str:
    """Адрес через /player/proxy с url, base и версией прокси. Якорь, about:, blob:, data:, javascript:, mailto:, tel: и
    не http(s) — как есть."""
    if not url:
        return url
    raw = html.unescape(url).strip()
    lower = raw.lower()
    if (
        lower.startswith("#")
        or lower.startswith("about:")
        or lower.startswith("blob:")
        or lower.startswith("data:")
        or lower.startswith("javascript:")
        or lower.startswith("mailto:")
        or lower.startswith("tel:")
    ):
        return raw
    absolute = urljoin(base or "", raw)
    if not _valid_http_url(absolute):
        return raw
    return (
        f"/player/proxy?url={quote(absolute, safe='')}"
        f"&base={quote(base or absolute, safe='')}&pv={_PROXY_VERSION}"
    )


def _guess_base(url: str, base: str | None) -> str:
    """База переписывания: base, если это годный адрес, иначе сам url."""
    if base and _valid_http_url(base):
        return base
    return url


def _path_proxy_url(url: str, base: str, *, document: bool = False) -> str:
    """Адрес /player/modules/… или /player/documents/… (схема, хост, путь, query) — для ESM-модулей и документов кадра;
    адрес с логином и паролем — через /player/proxy."""
    absolute = urljoin(base, html.unescape(url).strip())
    if not _valid_http_url(absolute):
        return url
    parsed = urlsplit(_ascii_url(absolute))
    if parsed.username or parsed.password:
        return _proxy_url(url, base)
    # Разбор ESM-импортов и location.search страницы — без параметров прокси в адресе.
    kind = "documents" if document else "modules"
    return urlunsplit(("", "", f"/player/{kind}/{parsed.scheme}/{parsed.netloc}{parsed.path or '/'}",
                       parsed.query, parsed.fragment))


def _module_proxy_url(url: str, base: str) -> str:
    """Адрес ESM-модуля: /player/modules/…."""
    return _path_proxy_url(url, base)


def _is_kodik_base(base: str) -> bool:
    """Адрес на хосте Kodik (kodikplayer.com и поддомены)."""
    try:
        host = urlparse(base).netloc.lower()
    except Exception:
        return False
    return host == "kodikplayer.com" or host.endswith(".kodikplayer.com")


def _is_alloha_base(base: str) -> bool:
    """Адрес на хосте Alloha (alloha.yani.tv и поддомены)."""
    try:
        host = urlparse(base).netloc.lower()
    except Exception:
        return False
    return host == "alloha.yani.tv" or host.endswith(".alloha.yani.tv")
