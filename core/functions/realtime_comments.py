"""
Комментарии в живом соединении: вкладка подписывается на ветки, которые у неё на экране (тайтл и текущая серия), и
получает события этих веток от соцсети — новый, удалённый комментарий и «Нравится» (clients.md, 9.2).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть Hub (core/functions/realtime.py). Соцсеть шлёт события всех веток AsoPlay без подписки; здесь они расходятся
только по вкладкам, подписанным на объект (индекс by_object), — без перебора всех соединений. По ключу тайтла страница
узнаёт и о новой серии: кадр «episodes» шлёт круг уведомлений (core/functions/new_episodes.py); по ключу серии — о
новых краях опенинга и эндинга: кадр «skips» шлёт свой поиск по звуку (core/modules/skip/job.py). Подписка есть и у
гостей: комментарии открыты всем. События без гарантии доставки: после переподключения вкладка подписывается снова и
перечитывает первую страницу.
"""
from __future__ import annotations

from typing import Any

from core.functions.comments import OBJECT

MAX_WATCH = 2  # тайтл и текущая серия
ACTIONS = {"added", "deleted", "liked"}


def _int_or_none(value: Any, top: int) -> bool:
    """Целое от 0 до top или None (bool не годится)."""
    return value is None or (isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= top)


class HubComments:
    """Подписки вкладок на ветки комментариев и рассылка событий соцсети по ним.

    Миксин Hub (core/functions/realtime.py): своего состояния нет. Берёт у Hub:
    - атрибуты из Hub.__init__: by_object, conns;
    - методы Hub: send."""

    def watch_comments(self, conn: Any, objects: Any) -> None:
        """Кадр comments.watch: до MAX_WATCH ключей объектов AsoPlay; неверные отбрасываются, прежние заменяются."""
        wanted = frozenset(o for o in objects[:MAX_WATCH] if isinstance(o, str) and OBJECT.match(o)) \
            if isinstance(objects, list) else frozenset()
        self.unwatch_comments(conn)
        conn.comment_objects = wanted
        for key in wanted:
            self.by_object.setdefault(key, set()).add(conn.id)

    def unwatch_comments(self, conn: Any) -> None:
        """Снять подписки вкладки (новая подписка или уход вкладки)."""
        for key in conn.comment_objects:
            ids = self.by_object.get(key)
            if ids is not None:
                ids.discard(conn.id)
                if not ids:
                    del self.by_object[key]
        conn.comment_objects = frozenset()

    async def comment_event(self, data: dict[str, Any]) -> None:
        """Событие client_comment — кадр «comment» вкладкам, подписанным на этот объект; неверное событие — мимо.
        При added соцсеть кладёт в событие сам комментарий в виде гостя (поле comment, clients.md 9.2): с тем же id и
        объектом он идёт в кадре, гость берёт его оттуда без запроса (js/chat/store-live.js); иначе кадр без поля."""
        key, action = data.get("object"), data.get("action")
        comment_id, thread, moment = data.get("comment_id"), data.get("thread"), data.get("moment")
        if not (isinstance(key, str) and OBJECT.match(key) and action in ACTIONS
                and isinstance(comment_id, int) and not isinstance(comment_id, bool) and comment_id > 0
                and _int_or_none(thread, 2**63) and _int_or_none(moment, 86400)):
            return
        frame = {"type": "comment", "object": key, "comment_id": comment_id, "thread": thread, "moment": moment,
                 "action": action}
        if _int_or_none(data.get("likes_count"), 2**31) and data.get("likes_count") is not None:
            frame["likes_count"] = data["likes_count"]
        comment = data.get("comment")
        if (action == "added" and isinstance(comment, dict) and type(comment.get("id")) is int
                and comment["id"] == comment_id and comment.get("object") == key):
            frame["comment"] = comment
        for conn_id in list(self.by_object.get(key, ())):
            conn = self.conns.get(conn_id)
            if conn:
                await self.send(conn, frame)

    async def episodes_event(self, mal_id: int, episode: int) -> None:
        """У тайтла mal_id вышла серия episode — кадр «episodes» вкладкам, подписанным на тайтл: страница сама решит,
        перечитать ли список серий (js/player/status-watch.js)."""
        frame = {"type": "episodes", "mal_id": mal_id, "episode": episode}
        for conn_id in list(self.by_object.get(f"asoplay:anime:{mal_id}", ())):
            conn = self.conns.get(conn_id)
            if conn:
                await self.send(conn, frame)

    async def skips_event(self, mal_id: int, episode: int, kind: str, dub: str) -> None:
        """У серии episode тайтла mal_id новые края в группе (вид плеера kind, озвучка dub) — кадр «skips» вкладкам,
        подписанным на серию: страница с этой озвучкой сама спросит /src/skip."""
        frame = {"type": "skips", "mal_id": mal_id, "episode": episode, "kind": kind, "dub": dub}
        for conn_id in list(self.by_object.get(f"asoplay:episode:{mal_id}.{episode}", ())):
            conn = self.conns.get(conn_id)
            if conn:
                await self.send(conn, frame)
