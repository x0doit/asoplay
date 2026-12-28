"""
Присутствие друзьям по живому соединению: друзья тех, кто на сайте, и события «зашёл, вышел, смотрит».

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Человек на AsoPlay, пока хоть одна его вкладка открыта и на экране (core/functions/presence.py). Событие о нём
уходит его друзьям из Anime Social, которые сейчас на сайте, — с учётом его настроек (hide_presence, show_watching), а
самой соцсети — одно из трёх (clients.md 9.1): видим (со «смотрит»), скрыт (вкладки есть, но в фоне, в простое или с
hide_presence; и пауза GRACE после последней — перезагрузку держим мы) или ушёл. Записи списков человека его друзьям
на сайте — кадром friend_lists, по правилу privacy.lists_shown и не у удалённого им аккаунта, как у блока «Друзья»
тайтла. HubPresence — миксин Hub (core/functions/realtime.py): своего состояния нет.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any

from core.classes import accounts, as_sessions
from core.config.config import SITE_URL
from core.functions import friends as friend_data, presence, privacy as privacy_rules, social_counters

log = logging.getLogger("asoplay.realtime")

PRIVACY_TTL = 60


class HubPresence:
    """Присутствие друзьям: кто из друзей на сайте и что им сообщать — зашёл, вышел, начал или перестал смотреть.

    Миксин Hub (core/functions/realtime.py): своего состояния нет. Берёт у Hub:
    - атрибуты из Hub.__init__: _clock, _loop, _privacy, _titles, briefs, by_user, conns, followers,
      friends, on_screen, published, social, told;
    - методы Hub: send, spawn (через social_counters.changed); HubBackground: arm_fade; HubSocial: _to_people."""
    async def load_friends(self, conn: Conn) -> None:
        """Друзья из соцсети — по токену сессии соцсети этого человека; без неё друзей нет."""
        ua = conn.ws.headers.get("user-agent") or ""
        try:
            token = await asyncio.to_thread(as_sessions.access_token, conn.session, conn.ip, ua) if as_sessions.enabled() else None
            if token:
                # friend_data.friend_ids сам сообщит id через friend_listeners
                await asyncio.to_thread(friend_data.friend_ids, conn.user_id, token, conn.ip, ua)
        except Exception as exc:  # noqa: BLE001 — без друзей соединение всё равно работает
            log.info("Could not load friends for realtime: %s", exc)

    def set_friends(self, user_id: int, ids: frozenset[int]) -> None:
        """Запомнить друзей человека и обратный указатель «кому о ком сообщать»; пустой набор — забыть."""
        if ids and user_id not in self.by_user:
            return
        old = self.friends.get(user_id, frozenset())
        for fid in old - ids:
            watchers = self.followers.get(fid)
            if watchers:
                watchers.discard(user_id)
                if not watchers:
                    self.followers.pop(fid, None)
        for fid in ids - old:
            self.followers.setdefault(fid, set()).add(user_id)
        if ids:
            self.friends[user_id] = ids
        else:
            self.friends.pop(user_id, None)

    def friends_from_thread(self, user_id: int, ids: list[int]) -> None:
        """set_friends из потока (friend_listeners) — в цикл событий хаба."""
        if self._loop is not None:
            self._loop.call_soon_threadsafe(self.set_friends, user_id, frozenset(ids))

    # ----- события друзьям -----
    async def _rules(self, user_id: int) -> privacy_rules.Privacy:
        """Настройки присутствия человека с кешем на PRIVACY_TTL секунд; база недоступна — никому не показывать."""
        hit = self._privacy.get(user_id)
        if hit and hit[0] > self._clock():
            return hit[1]
        try:
            rules = (await asyncio.to_thread(privacy_rules.for_users, [user_id])).get(user_id, privacy_rules.Privacy())
        except Exception:  # noqa: BLE001 — база недоступна: никому не показываем ни присутствия, ни списков
            return privacy_rules.Privacy(hide_presence=True, hide_lists=True)
        self._privacy[user_id] = (self._clock() + PRIVACY_TTL, rules)
        return rules

    async def _title(self, mal_id: int, fallback: str) -> tuple[str, str]:
        """Название и постер тайтла из кеша страниц тайтлов; нет строки — название из вкладки."""
        if mal_id not in self._titles:
            try:
                found = (await asyncio.to_thread(presence.title_cards, [mal_id])).get(mal_id)
            except Exception:  # noqa: BLE001
                found = None
            if len(self._titles) > 5000:
                self._titles.clear()
            if found:
                self._titles[mal_id] = found
            title, poster = found or ("", "")
            return title or fallback, poster
        title, poster = self._titles[mal_id]
        return title or fallback, poster

    async def publish(self, user_id: int) -> None:
        """Сообщить друзьям, если для них что-то изменилось: зашёл, вышел, начал или перестал смотреть."""
        mark = presence.presence.current().get(user_id)
        self.arm_fade(user_id)  # идёт пауза — таймер «вышел» на её конец
        back = mark is not None and user_id not in self.on_screen  # вернулся на экран после перерыва (или впервые)
        (self.on_screen.add if mark is not None else self.on_screen.discard)(user_id)
        rules = await self._rules(user_id) if mark else privacy_rules.Privacy()
        here = mark is not None and not rules.hide_presence
        watching = None
        if here and rules.show_watching and mark.mal_id:
            title, poster = await self._title(mark.mal_id, mark.title)
            if title:
                watching = {"mal_id": mark.mal_id, "title": title, "poster": poster, "path": f"/anime/{mark.mal_id}"}
        state = (here, (watching["mal_id"], watching["title"]) if watching else None)
        was = self.published.get(user_id, (False, None))
        if back or (here and not was[0]):
            # Колокольчик: пока соцсеть не считала человека «здесь», событий о нём не было — числа заново через DELAY,
            # когда «здесь» она уже приняла; у кого hide_presence, повод один — возврат на экран
            social_counters.changed(self, [user_id])
        self._tell(user_id, here, watching)
        if was == state:
            return
        brief = self.briefs.get(user_id)
        if here:
            self.published[user_id] = state
        else:
            self.published.pop(user_id, None)
            if user_id not in self.by_user:
                self.briefs.pop(user_id, None)
        if not brief:
            return
        event = {"type": "presence", "user": brief, "on_asoplay": here, "watching": watching}
        for viewer in list(self.followers.get(user_id, ())):
            for conn_id in list(self.by_user.get(viewer, ())):
                conn = self.conns.get(conn_id)
                if conn:
                    await self.send(conn, event)

    def _tell(self, user_id: int, here: bool, watching: dict[str, Any] | None) -> None:
        """Соцсети, только при изменении: видим — online со «смотрит»; вкладки есть, но не видим (фон, простой,
        hide_presence) или последняя закрылась меньше GRACE назад — скрыт, без «смотрит»; иначе — online: false."""
        if here:
            told = ("online", (watching["mal_id"], watching["title"]) if watching else None)
        else:
            told = ("hidden", None) if presence.presence.is_around(user_id) else None
        if self.told.get(user_id) == told:
            return
        if told and told[0] == "hidden":
            self.social.presence(user_id, True, None, hidden=True)
        else:
            self.social.presence(user_id, told is not None,
                                 {"title": watching["title"], "url": SITE_URL + watching["path"]} if watching else None)
        if told:
            self.told[user_id] = told
        else:
            self.told.pop(user_id, None)

    async def privacy_changed(self, user_id: int, lists_opened: bool = False) -> None:
        """Человек поменял настройки: сбросить кеш и сообщить друзьям, если для них что-то изменилось; списки скрыты —
        его друзьям на сайте friend_lists {hidden: true}: блоки «Друзья» тайтла уберут его статусы сразу; снял скрытие
        (lists_opened) — {hidden: false}: блоки перечитают себя один раз."""
        self._privacy.pop(user_id, None)
        await self.publish(user_id)
        shown = privacy_rules.lists_shown(await self._rules(user_id))
        if not shown or lists_opened:
            await self._to_people(sorted(self.followers.get(user_id, ())),
                                  {"type": "friend_lists", "user_id": user_id, "hidden": not shown})

    async def lists_to_friends(self, user_id: int, items: list[dict[str, Any]]) -> None:
        """Записи списков человека сменились: его друзьям на сайте — кадр friend_lists {user_id, items: [{mal_id,
        status}]}, те же данные, что у GET /account/friends/title/{id}; списки скрыты (privacy.lists_shown) или аккаунт
        удалён им самим — ничего, как у блока; соцсеть не ответила — тоже ничего."""
        viewers = sorted(self.followers.get(user_id, ()))
        if not viewers or not privacy_rules.lists_shown(await self._rules(user_id)):
            return
        try:
            who = await asyncio.to_thread(accounts.by_id, user_id)  # кеш accounts.TTL
        except Exception:  # noqa: BLE001 — не знаем, удалён ли: не показываем, как при сбое _rules
            return
        if not who or who.get("deleted"):
            return
        shown = [{"mal_id": item["mal_id"], "status": item.get("status")} for item in items]
        await self._to_people(viewers, {"type": "friend_lists", "user_id": user_id, "items": shown})

    def privacy_changed_from_thread(self, user_id: int, lists_opened: bool = False) -> None:
        """privacy_changed из обычного обработчика (поток)."""
        if self._loop is not None:
            asyncio.run_coroutine_threadsafe(self.privacy_changed(user_id, lists_opened), self._loop)
