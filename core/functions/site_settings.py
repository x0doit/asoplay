"""
Решения панели Anime Social для всего сайта: пометки тайтлов, плашка, функции, источники видео.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

То, что администраторы Anime Social решают в разделе «AsoPlay» панели (core/admin/router.py), — для всего сайта:

  - пометки тайтлов (aviev_title_flags): hidden — скрыт по жалобе правообладателя, pinned — закреплён в карусели
    главной, adult — 18+;
  - настройки (aviev_site_settings): notice — плашка на сайте, features — какие функции включены,
    sources — какие источники видео включены и в каком порядке, proxy_hosts — хосты, чьи картинки браузер
    сразу берёт через /proxy/img (core/functions/image_hosts.py), players_off — выключенные виды плееров:
    их озвучек нет в выборе, их кадры — кадр ошибки player_off, их медиа в прокси — 403. Выключенное автоматом
    самопроверки (selfcheck/offs.py) действует так же, но только в act и без среза медиа: играющее он не рвёт;
    skip — свой поиск опенинга по звуку: выключен, только эти тайтлы или все (core/functions/skip_switch.py).

Сайт спрашивает это на каждой странице, поэтому всё держится в памяти процесса: читается из базы при старте и
меняется вместе с базой в момент правки из панели (бэкенд работает одним процессом). Вкладкам состояние уходит
вместе с состоянием сервера по живому соединению (core/functions/realtime.py) — правка из панели видна сразу.
"""
from __future__ import annotations

import json
import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from core.classes import as_sessions
from core.classes.db import connect
from core.functions import image_hosts, player_hosts, skip_switch
from core.functions.selfcheck import offs as selfcheck_offs

log = logging.getLogger("asoplay.site_settings")

NOTICE_MAX = 500

# Источники видео, которые перебирает плеер, и порядок по умолчанию — тот, что был зашит в app.js.
SOURCES = (
    ("yummy_anime", "YummyAnime"),
    ("oldyummy", "OldYummy"),
    ("anilibria", "AniLibria"),
    ("sameband", "SameBand"),
)
SOURCE_NAMES = dict(SOURCES)


@dataclass(frozen=True)
class Flags:
    """Пометки тайтлов из панели: скрытые, закреплённые (свежие первыми) и 18+."""

    hidden: frozenset[int] = frozenset()
    pinned: tuple[int, ...] = ()           # свежезакреплённые первыми
    adult: frozenset[int] = frozenset()


@dataclass(frozen=True)
class Settings:
    """Настройки из панели: плашка, включённые функции, источники видео и их порядок, хосты картинок через прокси."""

    notice: dict[str, Any] = field(default_factory=lambda: {"text": "", "until": None})
    # selfcheck — автомат самопроверки (П18): False — наблюдает, True — выключает сам; kodik_own — Kodik в нашем
    # кадре (core/modules/player/kodik_own.py): False — кадр Kodik, как раньше
    features: dict[str, bool] = field(default_factory=lambda: {"comments": True, "password_login": True,
                                                               "as_login": True, "selfcheck": False,
                                                               "kodik_own": False})
    sources: tuple[dict[str, Any], ...] = ()
    proxy_hosts: tuple[dict[str, str], ...] = ()  # [{host, via}]; пусто, пока панель не сохранила список
    # Выключенные виды плееров (player_hosts.PLAYER_KINDS). Пока панель не сохранила — Alloha: его API не отвечает
    # адресам серверов (02.11), а AsoPlay всегда на сервере
    players_off: tuple[str, ...] = ("alloha",)
    skip: skip_switch.Switch = skip_switch.OFF  # свой поиск опенинга; пока панель не сохранила — выключен


class _State:
    """Пометки и настройки в памяти процесса: читаются из базы при старте и меняются вместе с ней
    при правке из панели."""

    def __init__(self) -> None:
        """Всё по умолчанию — до загрузки из базы."""
        self.flags = Flags()
        self.settings = Settings()
        self._lock = threading.Lock()

    def load(self) -> None:
        """Прочитать всё из базы. Нет таблиц (pass-5 не применён) или базы — всё по умолчанию."""
        try:
            with connect() as conn:
                cur = conn.cursor()
                cur.execute("SELECT mal_id, hidden, pinned, adult FROM aviev_title_flags ORDER BY updated_at DESC, mal_id DESC")
                rows = cur.fetchall()
                cur.execute("SELECT name, value FROM aviev_site_settings")
                stored = {name: parse_json(value) for name, value in cur.fetchall()}
        except Exception:  # noqa: BLE001 — без базы сайт работает с настройками по умолчанию
            log.exception("Could not read the panel settings; using defaults")
            return
        defaults = Settings()
        raw_notice = stored.get("notice") if isinstance(stored.get("notice"), dict) else {}
        features = stored.get("features") if isinstance(stored.get("features"), dict) else {}
        sources = stored.get("sources") if isinstance(stored.get("sources"), list) else []
        proxy_hosts = stored.get("proxy_hosts") if isinstance(stored.get("proxy_hosts"), list) else []
        players_off = (tuple(dict.fromkeys(k for k in stored["players_off"] if k in player_hosts.PLAYER_KINDS))
                       if isinstance(stored.get("players_off"), list) else defaults.players_off)
        with self._lock:
            self.flags = Flags(
                hidden=frozenset(int(r[0]) for r in rows if r[1]),
                pinned=tuple(int(r[0]) for r in rows if r[2]),
                adult=frozenset(int(r[0]) for r in rows if r[3]),
            )
            self.settings = Settings(
                notice={"text": str(raw_notice.get("text") or "")[:NOTICE_MAX],
                        "until": _int_or_none(raw_notice.get("until"))},
                features={k: bool(features.get(k, v)) for k, v in defaults.features.items()},
                sources=tuple(s for s in sources if isinstance(s, dict) and s.get("id") in SOURCE_NAMES),
                proxy_hosts=tuple(image_hosts.parse_proxy_hosts(proxy_hosts, strict=False)),
                players_off=players_off,
                skip=skip_switch.parse(stored.get("skip")),
            )


def parse_json(value: Any) -> Any:
    """Значение из базы как JSON; не JSON — None."""
    try:
        return json.loads(value or "null")
    except (TypeError, ValueError):
        return None


def _int_or_none(value: Any) -> int | None:
    """Положительное число (не bool) — целым; остальное — None."""
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else None


state = _State()

# Кого позвать, когда из панели что-то поменяли (core/functions/realtime.py рассылает вкладкам)
listeners: list[Callable[[set[str]], None]] = []


def changed(what: set[str]) -> None:
    """Сказать слушателям, что из панели поменяли what; сбой слушателя — в журнал, остальные всё равно узнают."""
    for listener in list(listeners):
        try:
            listener(what)
        except Exception:  # noqa: BLE001
            log.exception("A panel settings listener failed")


# ---------- для остального сайта ----------
def hidden(mal_id: Any) -> bool:
    """Тайтл скрыт по жалобе правообладателя."""
    return mal_id in state.flags.hidden


def adult(mal_id: Any) -> bool:
    """Тайтл помечен 18+."""
    return mal_id in state.flags.adult


def pinned() -> tuple[int, ...]:
    """Закреплённые в карусели главной тайтлы — свежие первыми."""
    return state.flags.pinned


def visible(items: list[Any], key: str = "mal_id") -> list[Any]:
    """Список тайтлов без скрытых по жалобе правообладателя. Элемент — словарь с id тайтла в MAL."""
    hidden_ids = state.flags.hidden
    if not hidden_ids:
        return items
    return [item for item in items if not (isinstance(item, dict) and item.get(key) in hidden_ids)]


def notice() -> dict[str, Any] | None:
    """Плашка для сайта, пока она действует."""
    current = state.settings.notice
    text, until = current.get("text") or "", current.get("until")
    if not text or (until and until <= time.time()):
        return None
    return {"text": text, "until": until}


def feature(name: str) -> bool:
    """Включена ли функция; о неизвестной панель не решала — включена."""
    return bool(state.settings.features.get(name, True))


def selfcheck_acts() -> bool:
    """Автомат самопроверки действует (act); не решено — наблюдает (feature() о незнакомом имени сказал бы «да»)."""
    return bool(state.settings.features.get("selfcheck", False))


def _auto_off() -> selfcheck_offs.Offs:
    """Выключенное автоматом — сайту только в act."""
    return selfcheck_offs.current if selfcheck_acts() else selfcheck_offs.Offs()


def sources_view() -> list[dict[str, Any]]:
    """Все источники плеера с тем, что про них решила панель: включён ли и какое место в порядке."""
    stored = {s["id"]: s for s in state.settings.sources}
    out = []
    for index, (sid, name) in enumerate(SOURCES):
        item = stored.get(sid, {})
        order = item.get("order")
        out.append({"id": sid, "name": name, "enabled": bool(item.get("enabled", True)),
                    "order": order if isinstance(order, int) and not isinstance(order, bool) else index + 1})
    out.sort(key=lambda s: (s["order"], [x[0] for x in SOURCES].index(s["id"])))
    return out


def source_order() -> list[str]:
    """Включённые источники в том порядке, в каком их перебирает плеер: без выключенных в панели и автоматом."""
    return [s["id"] for s in sources_view() if s["enabled"] and s["id"] not in _auto_off().sources]


def source_enabled(source: str) -> bool:
    """Включён ли источник: в панели и не выключен автоматом; источник не из списка плеера — включён."""
    if source not in SOURCE_NAMES:
        return True
    return source in source_order()


def player_off(url: str) -> bool:
    """Озвучка, кадр или документ плеера выключенного вида: в панели (players_off) или автоматом."""
    kind = player_hosts.player_kind(url)
    return kind is not None and (kind in state.settings.players_off or kind in _auto_off().players)


def player_cut(url: str) -> bool:
    """Медиа и запросы плеера в прокси: режет только выключение в панели — играющее автомат не рвёт (П18 §5)."""
    return player_hosts.player_kind(url) in state.settings.players_off


def skip_on(mal_id: int) -> bool:
    """Свой поиск опенинга по звуку для тайтла: панель включила его всем или этому тайтлу."""
    return skip_switch.allows(state.settings.skip, mal_id)


def players_view() -> dict[str, str]:
    """Виды плеера для страницы: on, off (автоматом) или off_manual (в панели)."""
    manual, auto_off = state.settings.players_off, _auto_off().players
    return {kind: "off_manual" if kind in manual else "off" if kind in auto_off else "on"
            for kind in player_hosts.PLAYER_KINDS}


def proxy_hosts() -> list[str]:
    """Хосты из панели, чьи картинки браузер сразу берёт через /proxy/img."""
    return [item["host"] for item in state.settings.proxy_hosts]


def img_hosts() -> list[str]:
    """Все хосты, которые принимает /proxy/img: хосты каталога и хосты из панели."""
    return list(dict.fromkeys([*image_hosts.IMG_HOSTS, *proxy_hosts()]))


def proxy_via(host: str) -> str:
    """Как сервер идёт к хосту картинки: vpn — если панель так велела для самой точной его записи, иначе site."""
    entry = image_hosts.entry_for(host, proxy_hosts())
    return next((item["via"] for item in state.settings.proxy_hosts if item["host"] == entry), "site")


def public_state() -> dict[str, Any]:
    """Что нужно каждой странице: плашка, скрытые, 18+ и закреплённые тайтлы, способы входа, порядок источников,
    виды плеера, хосты картинок через прокси."""
    flags = state.flags
    return {
        "notice": notice(),
        "hidden": sorted(flags.hidden),
        "adult": sorted(flags.adult),
        "pinned": list(flags.pinned),
        "login": {"social": as_sessions.enabled() and feature("as_login"), "password": feature("password_login")},
        "sources": source_order(),
        "players": players_view(),
        "proxy_hosts": proxy_hosts(),
        "img_hosts": img_hosts(),
    }
