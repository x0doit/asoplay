"""
Политика плееров для поиска у источников и для прокси плеера: белый список хостов прокси, снятые хосты, VK,
неиграющие плееры, предпочтения хостов.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Прокси плеера ходит только к хостам из PROXY_HOSTS (самим и их поддоменам), не к IP-адресам и без логина в адресе;
остальное — 403. Адрес после разрешения имени проверяет сетевой слой клиента (core/classes/http_public.py). Если
плеер перестал играть после смены CDN, его хост виден в журнале «player proxy refused»: его добавляют сюда, когда
убедились, что это хост самого плеера.

Снятые хосты (RETIRED_HOSTS) — плееры, от которых сайт отказался совсем. Их адреса всё ещё приходят от оставшихся
источников, поэтому отбрасываются по хосту, а не по виду плеера: озвучек и видео с ними нет (source_filters), кадр —
403, прокси к ним не ходит — в PROXY_HOSTS их нет.

Плееры VK и обёртка Yummy над VK никогда не грузятся как проксируемые документы: их видео идут только через
чистый фрейм AsoPlay, без плеера VK и рекламных скриптов обёртки. Остальные хосты ранжируются: CVH, затем Kodik,
затем Alloha, затем неизвестные; VK — ниже всех (VK_SCORE).
"""
import ipaddress
import re
from urllib.parse import parse_qs, unquote, urlsplit

import httpx

_VK_DOMAINS = ("vk.com", "vk.ru", "vkvideo.ru", "vkvideo.com")
_VK_WRAPPER_NAMES = {"iframevk.html", "iframevk"}
_VK_OWNER_RE = re.compile(r"-?[1-9]\d{0,19}")
_VK_VIDEO_RE = re.compile(r"[1-9]\d{0,19}")
# Score below every other player, including unknown hosts (0).
VK_SCORE = -10
# Куда ходит прокси плеера (/player/*, зеркала Kodik): сами хосты и их поддомены. Только плееры и их CDN — yani.tv
# целиком не входит, там сайт Yummy и его API.
PROXY_HOSTS = (
    "kodikplayer.com", "kodikres.com", "solodcdn.com",  # Kodik: плеер, хранилище, видео, превью и проба CDN
    "fonts.googleapis.com", "fonts.gstatic.com", "www.gstatic.com",  # шрифты и Cast в плеере Kodik
    "alloha.yani.tv", "vkvideo.cloud",  # Alloha: плеер и потоки HLS
    "cdn.plyr.io",  # Plyr в плеере Alloha: пустое видео blank.mp4, которым он останавливает загрузку
    "aksor.yani.tv", "aksor.tv",  # Aksor
    "tut-video.net",  # Aksor: видео — манифесты DASH и куски; CDN сверяет Referer со страницей плеера (её даёт base)
    "cdnvideohub.com",  # CVH: API и плеер
    "okcdn.ru", "mycdn.me", "vkuser.net", "ok.ru",  # видео CVH и чистого кадра VK
    *_VK_DOMAINS,  # встраивание VK читает сам сервер; документы VK — 403 (is_disabled_player_url)
)
# Снятые хосты (сами и их поддомены). Sibnet приходит от yummy_anime: страница плеера video.sibnet.ru/…/shell.php
# и MP4 с dv*.sibnet.ru
RETIRED_HOSTS = ("sibnet.ru",)


# Вид плеера по хосту (и пути у CVH): по нему плееры выключаются (site_settings.player_off — панель и автомат
# самопроверки) и считаются их отказы. У kodik и alloha хосты вида — и плеер, и его потоки: выключение в панели режет
# и медиа (player_cut). Потоки CVH и VK идут с общих хостов (okcdn.ru, mycdn.me, vkuser.net, ok.ru) без вида — их
# прокси не режет: у них выключение ведёт страница (статус-кадр → следующая озвучка с той же секунды)
PLAYER_KINDS = ("alloha", "kodik", "cvh", "vk")
_KIND_HOSTS = {
    # cdn.plyr.io — общая библиотека; сейчас её берёт только Alloha. Возьмёт другой плеер — вынести из вида alloha
    "alloha": ("alloha.yani.tv", "vkvideo.cloud", "cdn.plyr.io"),
    "kodik": ("kodikplayer.com", "kodikres.com", "solodcdn.com"),
    "cvh": ("cdnvideohub.com",),
}
# MSS в SYN прокси плеера (core/classes/tcp_mss.py): прогон MSS 23.12 — с обычным у хостов вида kodik зависало
# 16 рукопожатий TLS из 60, с 1400 — ни одного. Хост постеров CVH iv.okcdn.ru берёт то же значение без своего прогона,
# по зависаниям TLS к нему (решение 24.12, чтение 27.12 — убрало); vk.com и api.vk.ru — так же, по их зависаниям
# TLS (решение 27.12); видео okcdn.ru (vd…, vkvd…), vkuser.net и mycdn.me идут без MSS. Промежуточные значения
# без замера не берём.
SYN_MSS = 1400
_SYN_MSS_HOSTS = ("iv.okcdn.ru", "vk.com", "api.vk.ru")  # точными именами, без поддоменов


def syn_mss(host: str) -> int | None:
    """MSS для SYN прокси плеера к хосту: SYN_MSS у хостов вида kodik и их поддоменов и у _SYN_MSS_HOSTS (точным
    именем), иначе None (как у ОС)."""
    host = (host or "").strip().lower().rstrip(".")
    kodik = any(host == domain or host.endswith("." + domain) for domain in _KIND_HOSTS["kodik"])
    return SYN_MSS if kodik or host in _SYN_MSS_HOSTS else None


def player_kind(url: str) -> str | None:
    """Вид плеера по адресу его кадра или запроса: alloha, kodik, cvh, vk; чужой адрес и снятый хост — None."""
    try:
        _, host, path = _split(url)
    except ValueError:
        return None
    if path.endswith("/iframecvh.html"):
        return "cvh"
    if _is_vk_host(host) or path.rsplit("/", 1)[-1] in _VK_WRAPPER_NAMES:
        return "vk"
    return next((kind for kind, domains in _KIND_HOSTS.items()
                 if any(host == domain or host.endswith("." + domain) for domain in domains)), None)


def _split(url: str):
    """Адрес → (разобранный адрес, хост строчными без точки в конце, путь без %-кодов строчными без / в конце)."""
    parsed = urlsplit((url or "").strip())
    host = (parsed.hostname or "").lower().rstrip(".")
    return parsed, host, unquote(parsed.path).lower().rstrip("/")


def _is_vk_host(host: str) -> bool:
    """Хост VK или его поддомен."""
    return any(host == domain or host.endswith("." + domain) for domain in _VK_DOMAINS)


def _is_ip(host: str) -> bool:
    """IP-адрес ли это, а не имя (IPv6 — без скобок, как его отдаёт httpx)."""
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


def proxy_url_refusal(url: str) -> str | None:
    """Почему прокси плеера не пойдёт по адресу; None — пойдёт.

    Только http и https, без логина и пароля, хост — имя из PROXY_HOSTS или его поддомен, не IP-адрес. Адрес
    разбирается так же, как его разберёт httpx при запросе, поэтому проверенный хост и хост подключения совпадают.
    """
    try:
        parsed = httpx.URL(url)
    except (httpx.InvalidURL, TypeError, ValueError):
        return "bad url"
    if parsed.scheme not in {"http", "https"}:
        return "scheme"
    if parsed.userinfo:
        return "credentials"
    host = parsed.raw_host.decode("ascii", "replace").lower().rstrip(".")
    if _is_ip(host):
        return "ip address"
    if not any(host == domain or host.endswith("." + domain) for domain in PROXY_HOSTS):
        return "host not allowed"
    return None


def vk_video_ref(url: str) -> dict[str, str] | None:
    """Owner and video ids of a VK video behind Yummy's wrapper or a VK embed."""
    try:
        parsed, host, path = _split(url)
        query = parse_qs(parsed.query)
    except ValueError:
        return None
    first = lambda key: (query.get(key) or [""])[0].strip()
    if path.rsplit("/", 1)[-1] in _VK_WRAPPER_NAMES:
        value = first("id")
        owner, _, video = value.removeprefix("video").partition("_")
    elif _is_vk_host(host) and path.endswith("/video_ext.php"):
        owner, video = first("oid"), first("id")
    else:
        return None
    if not _VK_OWNER_RE.fullmatch(owner) or not _VK_VIDEO_RE.fullmatch(video):
        return None
    embed_hash = first("hash")
    return {"oid": owner, "id": video,
            "hash": embed_hash if re.fullmatch(r"[0-9a-f]{1,64}", embed_hash) else ""}


def is_disabled_player_url(url: str) -> bool:
    """VK players and Yummy's VK wrapper never load as proxied documents.

    Their videos play only through AsoPlay's clean frame, without the VK player
    or the wrapper's ad scripts.
    """
    try:
        _, host, path = _split(url)
    except ValueError:
        return False
    # Yummy wraps VK behind its own domain, so host checks alone are insufficient.
    return _is_vk_host(host) or path.rsplit("/", 1)[-1] in _VK_WRAPPER_NAMES


def is_retired_player_url(url: str) -> bool:
    """Адрес на снятом хосте (RETIRED_HOSTS) или его поддомене: страница плеера, его видео; битый адрес — нет."""
    try:
        _, host, _ = _split(url)
    except ValueError:
        return False
    return any(host == domain or host.endswith("." + domain) for domain in RETIRED_HOSTS)


def iframe_preference_score(url: str) -> int:
    """Насколько хорош плеер по адресу: CVH — 30, Kodik — 20, Alloha — 10, остальные — 0, VK — VK_SCORE."""
    try:
        _, host, path = _split(url)
    except ValueError:
        return 0
    if is_disabled_player_url(url):
        return VK_SCORE
    if path.endswith("/iframecvh.html"):
        return 30
    if host == "kodikplayer.com" or host.endswith(".kodikplayer.com"):
        return 20
    if host == "alloha.yani.tv" or host.endswith(".alloha.yani.tv"):
        return 10
    return 0
