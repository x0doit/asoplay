"""
Страницы сайта: «О сайте» (/about), «Правила сайта» (/rules), «Политика конфиденциальности» (/privacy) и
«Информация для правообладателей» (/copyright). Ссылки на них — в подвале оболочки (design/EDDAS/index.html).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Ответ — оболочка SPA со своим head (core/modules/page_heads.py, render) и разметкой страницы на месте noscript, как у
главной: 200, GET и HEAD, no-cache. Текст — core/modules/site_texts/{страница}.html, комментарии из него не выходят.
Подстановки: {{as:name}} — имя Anime Social, {{as:privacy}}, {{as:rules}}, {{as:terms}}, {{as:contacts}} — её страницы
из paths core/config/animesocial.json, {{as:abuse_email}} — почта для правообладателей оттуда же (abuse_email, без
него — animesocial.ABUSE_EMAIL), {{session_days}} и {{flow_minutes}} — сроки cookie из настроек,
{{events_days}} — сколько живут события для сети (as_events.WINDOW), {{team}} — карточки команды. Экраны сайта
(core/modules/site_side.py) встают на место пустого блока SCREENS_MARK в тексте /about: это не подстановка, код,
который её не знает, отдаёт блок пустым. Карточка справа с главными кнопками — site_texts/{страница}.card.html, с
теми же подстановками; раскладку, рисунок и оглавление собирает core/modules/site_side.py. Тексты и карточки
читаются один раз, при загрузке модуля, как шаблоны кадра плеера: процесс отвечает своими текстами и при замене кода
без простоя, пропавший файл — ошибка загрузки (её ловит проверка импорта до SIGHUP), а подстановки и версии картинок
считаются на каждый запрос. В SPA страница та же: js/app/site-page.js берёт разметку из ответа на тот же адрес.

Команда — core/config/team.json: id человека в Anime Social, имя и подписи. Имя и подписи — из файла; из сети по id
(API v2 с ключами клиента, core/classes/accounts.py: by_id и его память) — только аватар, и только https. Человек
определяется только по id: alias может сменить хозяина. Человека нет, сеть не ответила, аккаунт заблокирован или
удалён, аватар не https — запасной вид: первая буква имени, ссылка на профиль по id остаётся. Картинка лежит поверх
буквы: не загрузилась — видна буква (alt пустой). Всё из сети и из файла экранируется.
"""
from __future__ import annotations

import asyncio
import html
import json
import logging
import re
from pathlib import Path
from typing import Any, Sequence

from fastapi.responses import HTMLResponse

from core.classes import accounts
from core.config import animesocial, config
from core.config.config import SITE_NAME, SITE_URL
from core.functions import as_events, social_login
from core.modules import page_heads, site_side

log = logging.getLogger("asoplay.site_pages")

TEXTS = Path(__file__).resolve().parent / "site_texts"
TEAM_JSON = config.CONFIG_DIR / "team.json"
# Страница → заголовок и description ({as} — имя Anime Social); длинного тире нет ни там, ни в текстах
PAGES = {
    "about": ("О сайте", "AsoPlay: аниме онлайн со входом через аккаунт {as}. Кто делает сайт."),
    "rules": ("Правила сайта", "Правила AsoPlay: аккаунт, жалобы и поправки пропуска опенинга."),
    "privacy": ("Политика конфиденциальности", "Что хранит AsoPlay, какие cookie ставит и что передаёт в {as}."),
    "copyright": ("Информация для правообладателей", "Как правообладателю сообщить о нарушении прав на AsoPlay."),
}
NETWORK_PAGES = ("privacy", "rules", "terms", "contacts")  # ключи paths в animesocial.json
_SLOT = re.compile(r"\{\{([a-z_]+(?::[a-z_]+)?)\}\}")
_COMMENT = re.compile(r"<!--.*?-->\s*", re.S)
SCREENS_MARK = "<div data-site-screens></div>"  # место экранов сайта в тексте /about
# Тексты и карточки без комментариев — один раз, при загрузке: файла нет — ошибка загрузки
_FILES = {name: _COMMENT.sub("", (TEXTS / name).read_text(encoding="utf-8"))
          for kind in PAGES for name in (f"{kind}.html", f"{kind}.card.html")}


def _esc(value: Any) -> str:
    """Текст для HTML и атрибута в кавычках."""
    return html.escape(str(value), quote=True)


def _network_name() -> str:
    """Имя Anime Social из animesocial.json."""
    return str(animesocial.get_config().get("site_name") or "Anime Social")


def _fill(slot: str) -> str:
    """Значение подстановки {{slot}}; чужая подстановка — ошибка: текст с опечаткой не уходит людям."""
    if slot == "team":
        return team_html()
    if slot == "session_days":
        return str(config.SESSION_TTL_DAYS)
    if slot == "flow_minutes":
        return str(social_login.FLOW_TTL // 60)
    if slot == "events_days":
        return str(as_events.WINDOW.days)
    if slot == "as:name":
        return _esc(_network_name())
    if slot == "as:abuse_email":
        return _esc(animesocial.get_config()["abuse_email"])
    if slot.startswith("as:") and slot[3:] in NETWORK_PAGES:
        return _esc(animesocial.path_for(slot[3:]))
    raise KeyError(f"unknown slot {{{{{slot}}}}}")


def _text(name: str) -> str:
    """Текст site_texts/name (прочитан при загрузке) с подстановками; экраны сайта — на месте SCREENS_MARK."""
    text = _SLOT.sub(lambda found: _fill(found.group(1)), _FILES[name]).strip()
    return text.replace(SCREENS_MARK, site_side.screens_html()) if SCREENS_MARK in text else text


def outlet(kind: str) -> str:
    """Разметка страницы kind для #outlet: заголовок, текст и карточка из site_texts с подстановками, рисунок и
    оглавление (site_side.page)."""
    return site_side.page(kind, PAGES[kind][0], _text(f"{kind}.html"), _text(f"{kind}.card.html"))


def respond(kind: str) -> HTMLResponse:
    """HTML страницы kind: оболочка SPA, свои title, description, canonical и og, разметка на месте noscript."""
    title = f"{PAGES[kind][0]} | {SITE_NAME}"
    description = PAGES[kind][1].format(**{"as": _network_name()})
    return page_heads.render(outlet(kind), title=title, description=description, canonical=f"{SITE_URL}/{kind}",
                             og_title=title)


def attach(app, methods: Sequence[str]) -> None:
    """Маршруты страниц на app с методами methods (GET и HEAD, как у всех страниц): ответ собирается в потоке —
    файл текста и вопрос сети о команде не держат цикл событий."""
    for kind in PAGES:
        _attach(app, kind, list(methods))


def _attach(app, kind: str, methods: list[str]) -> None:
    """Маршрут страницы kind."""
    @app.api_route(f"/{kind}", methods=methods, response_class=HTMLResponse, include_in_schema=False)
    async def _page():
        """Страница сайта: оболочка SPA с её текстом."""
        return await asyncio.to_thread(respond, kind)


# ---------- команда ----------
def _members() -> list[dict[str, Any]]:
    """Команда из team.json: записи с id и именем; файла нет или он испорчен — никого (и строка в журнал)."""
    try:
        members = json.loads(TEAM_JSON.read_text(encoding="utf-8"))["members"]
    except (OSError, ValueError, KeyError, TypeError) as exc:
        log.error("team.json unreadable: %s", exc)
        return []
    return [m for m in members if isinstance(m, dict) and type(m.get("id")) is int and m["id"] > 0
            and isinstance(m.get("name"), str) and m["name"].strip()]


def _avatar(user_id: int) -> str:
    """Аватар человека из сети по id, только https; нет человека, сеть не ответила, бан или удаление — пусто."""
    try:
        found = accounts.by_id(user_id)
    except accounts.Unavailable:
        return ""
    if not found or found.get("deactivated") or found.get("deleted"):
        return ""
    url = found.get("avatar")
    return url if isinstance(url, str) and url.startswith("https://") else ""


def _card(member: dict[str, Any]) -> str:
    """Карточка человека: буква, поверх неё аватар из сети (если есть), имя и подписи из файла, ссылка на профиль."""
    name = member["name"].strip()
    avatar = _avatar(member["id"])
    image = f'<img src="{_esc(avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">' if avatar else ""
    lines = "".join(f'<span class="team__{key}">{_esc(member[key])}</span>' for key in ("role", "title")
                    if isinstance(member.get(key), str) and member[key].strip())
    return (f'<li class="team__item"><a class="team__card" href="{_esc(animesocial.profile_url(member["id"]))}" '
            f'target="_blank" rel="noopener"><span class="ed-ava team__ava">'
            f'<span class="ed-ava__initials" aria-hidden="true">{_esc(name[0].upper())}</span>{image}</span>'
            f'<span class="team__text"><span class="team__name">{_esc(name)}</span>{lines}</span></a></li>')


def team_html() -> str:
    """Карточки команды списком; никого нет — пусто."""
    cards = [_card(member) for member in _members()]
    return f'<ul class="team">{"".join(cards)}</ul>' if cards else ""
