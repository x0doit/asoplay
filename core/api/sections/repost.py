"""
«Поделиться» тайтлом или серией: на своей стене Anime Social и в её диалогах и беседах — как окно «Поделиться» на
сайте соцсети (docs/api/clients.md соцсети, раздел 5).

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запросы — от имени человека через friend_data.social_call (core/functions/friends.py), в потоке: обработчики async,
потому что тайтл берётся через title_cache.lookup (кеш страниц, нет — каталог с записью в кеш; заодно страница уже
в кеше, когда её скачивает сервер соцсети для карточки ссылки). Ссылку и название строит сервер: клиент присылает
только mal_id и номер серии. В адресах нет слова share: блокировщики рекламы режут такие запросы.
"""
from __future__ import annotations

import asyncio
import re
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from core.config import animesocial
from core.config.config import SITE_URL
from core.functions import friends as friend_data, sessions, site_settings
from core.functions.sessions import current_user_required
from core.modules import title_cache, title_render

router = APIRouter(prefix="/account/repost")

TO_MAX = 10              # получателей за раз — как в окне сайта
WALL_TEXT = 5000         # запись на стене целиком — предел соцсети
MESSAGE_TEXT = 4000      # сообщение целиком — предел соцсети
MAL_TOP = 10_000_000     # id тайтла — меньше этого (как presence.MAL_MAX)
EP_TOP = 10_001          # номер серии — до 10 000, как в прогрессе
_TO = re.compile(r"[ut][1-9][0-9]{0,9}")


class WallIn(BaseModel):
    """«На своей стене»: тайтл, серия (необязательно) и комментарий. mal_id и ep проверяются сами: bool и
    дробное — 400, как «только целые» везде."""
    mal_id: Any = None
    ep: Any = None
    text: str = Field("", max_length=8000)


class SendIn(WallIn):
    """«В сообщении»: ещё получатели — «u17» (диалог) и «t4» (беседа), как to в /share/targets соцсети."""
    to: list[Any] = Field(default_factory=list, max_length=100)


def _whole(value: Any, top: int) -> int | None:
    """Целое от 1 до top − 1, без bool и дробных; иначе None."""
    return value if type(value) is int and 0 < value < top else None


def _query_whole(value: str, top: int) -> int | None:
    """Число из адреса запроса: только цифры ASCII, от 1 до top − 1; иначе None."""
    return _whole(int(value), top) if re.fullmatch(r"[0-9]{1,10}", value) else None


def _ids(mal_id: int | None, ep: int | None, ep_given: bool) -> tuple[int, int]:
    """mal_id и серия (0 — без серии) или 400."""
    if mal_id is None or (ep_given and ep is None):
        raise HTTPException(400, "bad title or episode")
    return mal_id, ep or 0


async def _page(mal_id: int) -> dict[str, Any]:
    """Запись страницы тайтла: кеш, нет — каталог с записью в кеш (title_cache.lookup). Скрыт по жалобе
    правообладателя — 451, как его страница; нет в MAL — 404; каталог недоступен — 503 из lookup."""
    if site_settings.hidden(mal_id):
        raise HTTPException(451, "title hidden")
    info = await title_cache.lookup(mal_id)
    if info is None:
        raise HTTPException(404, "title not found")
    if "title_en" not in info:  # только что из каталога: lookup вернул mal_id и slug, названия — в кеше
        info = (await asyncio.to_thread(title_cache.load_cached, mal_id)) or info
    return info


def _link(info: dict[str, Any], ep: int) -> str:
    """Адрес страницы тайтла, как в canonical; серия — ?ep=N&chat=0: страница откроет эту серию без чата (голая
    ?ep=N — ссылка ответа в чате серии, comments.py: она чат открывает)."""
    url = title_cache.canonical_url(int(info["mal_id"]), info["slug"])
    return f"{url}?ep={ep}&chat=0" if ep else url


def _line(info: dict[str, Any], ep: int) -> str:
    """Строка о тайтле для текста: название, как в заголовке страницы, и серия — «Фрирен, 5 серия»."""
    name = title_render.title_name(info)
    return f"{name}, {ep} серия" if ep else name


def _target(item: Any) -> dict[str, Any] | None:
    """Строка окна из ShareTarget соцсети: to, беседа или человек, имя, аватар, can_send; чужое — None."""
    if not isinstance(item, dict) or not isinstance(item.get("to"), str) or not _TO.fullmatch(item["to"]):
        return None
    talk, user = item.get("talk"), item.get("user")
    if item["to"][0] == "t" and isinstance(talk, dict):
        avatar = talk.get("avatar") if isinstance(talk.get("avatar"), str) else ""
        name, avatar = str(talk.get("title") or "").strip() or "Беседа", animesocial.absolute(avatar) or None
    elif item["to"][0] == "u" and isinstance(user, dict) and friend_data.positive_ids([user.get("id")]):
        person = friend_data.person(user)
        name, avatar = person["name"], person["avatar"]
    else:
        return None
    return {"to": item["to"], "talk": item["to"][0] == "t", "name": name, "avatar": avatar,
            "can_send": item.get("can_send") is True}


def _recipients(raw: list[Any]) -> list[str]:
    """Получатели «u17» и «t4»: id от 1 до 2^31 − 1, без повторов, от 1 до TO_MAX; иначе 400."""
    to = [x for x in raw if isinstance(x, str) and _TO.fullmatch(x) and int(x[1:]) < 2 ** 31]
    if not 0 < len(to) <= TO_MAX or len(to) != len(raw) or len(set(to)) != len(to):
        raise HTTPException(400, "bad recipients")
    return to


@router.get("/targets")
async def targets(request: Request, mal_id: str = "", ep: str = "",
                  user: dict[str, Any] = Depends(current_user_required),
                  session: str | None = Cookie(default=None, alias=sessions.COOKIE_NAME)) -> dict[str, Any]:
    """Окно «Поделиться»: карточка ссылки, как её покажет стена соцсети (заголовок нашей страницы и домен), строка
    о тайтле, сколько знаков остаётся на комментарий (text_max: запись и сообщение целиком — в пределах соцсети)
    и кому отправить — GET /share/targets соцсети: недавние диалоги и беседы, потом друзья; can_send false —
    показать неактивными. max — сколько выбрать за раз, не больше TO_MAX."""
    mal, num = _ids(_query_whole(mal_id, MAL_TOP), _query_whole(ep, EP_TOP) if ep else None, bool(ep))
    info = await _page(mal)
    data = await asyncio.to_thread(friend_data.social_call, request, session, "GET", "/share/targets")
    data = data if isinstance(data, dict) else {}
    top = data.get("max")
    host = (urlsplit(SITE_URL).hostname or "").removeprefix("www.")
    line = _line(info, num)
    return {"card": {"title": title_render.head_title(info), "host": host}, "line": line,
            "text_max": {"wall": WALL_TEXT - (len(line) + 1 if num else 0),
                         "message": MESSAGE_TEXT - len(line) - len(_link(info, num)) - 2},
            "max": min(top, TO_MAX) if _whole(top, TO_MAX + 1) else TO_MAX,
            "items": [t for t in map(_target, data.get("items") or []) if t]}


@router.post("/wall")
async def wall(payload: WallIn, request: Request, user: dict[str, Any] = Depends(current_user_required),
               session: str | None = Cookie(default=None, alias=sessions.COOKIE_NAME)) -> dict[str, Any]:
    """«На своей стене»: запись с комментарием и карточкой ссылки — её заголовок и домен соцсеть берёт с нашей
    страницы. Серия — строкой «Название, N серия» в тексте: в карточке её не видно. Пределы и антиспам — соцсети;
    ответ — адрес записи на сайте соцсети (url), если он на её домене."""
    mal, num = _ids(_whole(payload.mal_id, MAL_TOP), _whole(payload.ep, EP_TOP), payload.ep is not None)
    info = await _page(mal)
    text = "\n".join(x for x in (payload.text.strip(), _line(info, num) if num else "") if x)
    if len(text) > WALL_TEXT:
        raise HTTPException(400, "text too long")
    post = await asyncio.to_thread(friend_data.social_call, request, session, "POST", f"/users/{int(user['id'])}/wall",
                                   {"text": text, "link": _link(info, num)})
    url = post.get("url") if isinstance(post, dict) else None
    return {"ok": True, "url": url if isinstance(url, str) and url.startswith(animesocial.site_url() + "/") else ""}


@router.post("/send")
async def send(payload: SendIn, request: Request, user: dict[str, Any] = Depends(current_user_required),
               session: str | None = Cookie(default=None, alias=sessions.COOKIE_NAME)) -> dict[str, Any]:
    """«В сообщении»: каждому из to — одно сообщение: комментарий, строка «Название[, N серия]» и адрес; по запросу
    на получателя. Отказ получателя — в failed с кодом соцсети, остальным уходит. Лимит (429) или соцсеть недоступна
    (503) — рассылка останавливается, остальным — flood или unavailable. Связи с соцсетью нет — 409, а если часть уже
    ушла — остальным unlinked."""
    mal, num = _ids(_whole(payload.mal_id, MAL_TOP), _whole(payload.ep, EP_TOP), payload.ep is not None)
    to = _recipients(payload.to)
    info = await _page(mal)
    message = "\n".join(x for x in (payload.text.strip(), _line(info, num), _link(info, num)) if x)
    if len(message) > MESSAGE_TEXT:
        raise HTTPException(400, "text too long")
    sent: list[str] = []
    failed: list[dict[str, str]] = []
    for i, target in enumerate(to):
        path = f"/{'dialogs' if target[0] == 'u' else 'talks'}/{target[1:]}/messages"
        try:
            await asyncio.to_thread(friend_data.social_call, request, session, "POST", path, {"text": message})
        except HTTPException as exc:
            stop = {429: "flood", 503: "unavailable"}.get(exc.status_code)
            if exc.status_code == 409 and exc.detail == friend_data.UNLINKED:
                if not sent:
                    raise
                stop = "unlinked"
            if stop:
                failed += [{"to": rest, "reason": stop} for rest in to[i:]]
                break
            failed.append({"to": target, "reason": exc.detail if isinstance(exc.detail, str) else "error"})
            continue
        sent.append(target)
    return {"sent": sent, "failed": failed}
