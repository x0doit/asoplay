"""
«Поделиться» (core/api/sections/repost.py): кому отправить из /share/targets соцсети и карточка для предпросмотра,
запись на своей стене с карточкой тайтла или серии (отказ соцсети — её код, не 503) и рассылка по одному сообщению
с той же карточкой — с отказами, остановкой на лимите и проверкой входа. Поля карточки — test_repost_card.py.
Соцсеть, Shikimori, кеш страниц и сессии — подделки; живую базу, соцсеть и Shikimori не трогают.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core.api.sections import repost
from core.auth import current_user_required
from core.classes import as_api, as_sessions, http_cache
from core.functions import sessions, site_settings
from core.modules import share_card, title_cache

PAGE = {"mal_id": 52991, "slug": "frieren", "title_ru": "Фрирен", "title_en": "Frieren", "title_jp": ""}


class SocialFake:
    """Соцсеть: /share/targets, стена и сообщения; refuse — отказы по пути (код ошибки и статус)."""

    def __init__(self):
        self.requests, self.refuse = [], {}

    def __call__(self, method, path, *, token=None, body=None, user_ip="", user_agent=""):
        self.requests.append((method, path, body))
        if path in self.refuse:
            raise as_api.ASApiError(*self.refuse[path])
        if path == "/share/targets":
            return {"max": 10, "items": [
                {"to": "t4", "type": "talk", "talk": {"id": 4, "title": "Клуб", "avatar": ""}, "can_send": True},
                {"to": "u11", "type": "dialog", "user": {"id": 11, "first_name": "Аня", "last_name": "К",
                                                         "avatar": None}, "can_send": False, "reason": "privacy"},
                {"to": "x1", "type": "dialog"}, "junk"]}
        return {"url": "https://evil.test/wall7_1"} if path.endswith("/wall") else {"id": 1}


class RepostTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(repost.router)
        app.dependency_overrides[current_user_required] = lambda: {"id": 7}
        self.client = TestClient(app)
        self.client.cookies.set(sessions.COOKIE_NAME, "s" * 64)
        self.social = SocialFake()
        self.hidden = set()

        async def lookup(mal_id):
            return {"mal_id": mal_id, "slug": "frieren"} if mal_id == 52991 else None  # из каталога: без названий

        async def shiki(method, url, **kwargs):  # Shikimori не ответил: карточка без описания, с постером
            raise http_cache.HTTPException(503, "upstream rate limited")

        for p in (patch.object(as_sessions, "enabled", return_value=True),
                  patch.object(as_sessions, "access_token", return_value="asa_token"),
                  patch.object(as_sessions, "forget_if_dead", return_value=False),
                  patch.object(as_api, "call", side_effect=self.social),
                  patch.object(title_cache, "lookup", side_effect=lookup),
                  patch.object(title_cache, "load_cached", return_value=dict(PAGE)),
                  patch.object(site_settings, "hidden", side_effect=lambda mal_id: mal_id in self.hidden),
                  patch.object(http_cache, "cached_fetch", side_effect=shiki)):
            p.start()
            self.addCleanup(p.stop)
        self.url = title_cache.canonical_url(52991, "frieren")
        self.card = share_card.card(PAGE, 5, None)

    def test_targets_bring_the_card_and_whom_to_send(self):
        data = self.client.get("/account/repost/targets", params={"mal_id": "52991", "ep": "5"}).json()
        self.assertEqual(data["card"], self.card)  # та же карточка, что уйдёт на стену и в сообщения
        self.assertEqual(data["card"]["url"], f"{self.url}?ep=5&chat=0")  # chat=0: чат серии не открывается
        self.assertEqual((data["text_max"], data["max"]), ({"wall": 5000, "message": 4000}, 10))
        self.assertEqual(data["items"], [
            {"to": "t4", "talk": True, "name": "Клуб", "avatar": None, "can_send": True},
            {"to": "u11", "talk": False, "name": "Аня К", "avatar": None, "can_send": False}])
        self.hidden.add(52991)
        self.assertEqual(self.client.get("/account/repost/targets", params={"mal_id": "52991"}).status_code, 451)
        self.assertEqual(self.client.get("/account/repost/targets", params={"mal_id": "1"}).status_code, 404)

    def test_the_wall_post_carries_the_card_and_only_the_comment_as_text(self):
        self.assertEqual(self.client.post("/account/repost/wall", json={"mal_id": 52991, "text": " Смотрите "}).json(),
                         {"ok": True, "url": ""})  # адрес не на домене соцсети — не отдаётся
        self.client.post("/account/repost/wall", json={"mal_id": 52991, "ep": 5, "text": "  "})
        self.assertEqual(self.social.requests, [
            ("POST", "/users/7/wall", {"text": "Смотрите", "card": share_card.card(PAGE, 0, None)}),
            ("POST", "/users/7/wall", {"card": self.card})])  # без комментария — без текста
        self.social.refuse = {"/users/7/wall": (422, "validation_failed")}  # карточку не приняли: 403 с её кодом
        r = self.client.post("/account/repost/wall", json={"mal_id": 52991})
        self.assertEqual((r.status_code, r.json()), (403, {"detail": "validation_failed"}))
        self.social.refuse = {"/users/7/wall": (403, "user_banned")}  # страница заблокирована: отказ, а не 503
        r = self.client.post("/account/repost/wall", json={"mal_id": 52991})
        self.assertEqual((r.status_code, r.json()), (403, {"detail": "user_banned"}))

    def test_each_recipient_gets_one_message_refusals_are_listed_and_a_limit_stops_the_rest(self):
        self.social.refuse = {"/talks/4/messages": (403, "not_member"), "/dialogs/12/messages": (429, "rate_limited")}
        r = self.client.post("/account/repost/send", json={"mal_id": 52991, "ep": 5, "text": "Глянь",
                                                            "to": ["u11", "t4", "u12", "u13"]}).json()
        self.assertEqual(r, {"sent": ["u11"], "failed": [{"to": "t4", "reason": "not_member"},
                                                         {"to": "u12", "reason": "flood"},
                                                         {"to": "u13", "reason": "flood"}]})
        self.assertEqual(self.social.requests, [("POST", f"/{p}/messages", {"text": "Глянь", "card": self.card})
                                                for p in ("dialogs/11", "talks/4", "dialogs/12")])
        self.social.requests, self.social.refuse = [], {"/dialogs/11/messages": (500, "server_error")}
        r = self.client.post("/account/repost/send", json={"mal_id": 52991, "to": ["u11", "t4"]}).json()
        self.assertEqual(r["failed"], [{"to": "u11", "reason": "unavailable"}, {"to": "t4", "reason": "unavailable"}])
        self.assertEqual(len(self.social.requests), 1)  # 503 — дальше не шлём

    def test_bad_input_is_refused_before_the_social_network(self):
        send = [{"to": []}, {"to": ["u1", "u1"]}, {"to": [f"u{i}" for i in range(1, 12)]}, {"to": ["u0"]},
                {"to": [f"u{2 ** 31}"]}, {"to": ["g4"]}, {"to": [11]}, {"to": ["u1"], "ep": True},
                {"to": ["u1"], "ep": 2.5}, {"to": ["u1"], "ep": 0}, {"to": ["u1"], "mal_id": True},
                {"to": ["u1"], "text": "я" * 4001}]
        for extra in send:
            self.assertEqual(self.client.post("/account/repost/send", json={"mal_id": 52991, **extra}).status_code,
                             400, extra)
        self.assertEqual(self.client.post("/account/repost/wall", json={"mal_id": 52991, "ep": 5,
                                                                         "text": "я" * 5001}).status_code, 400)
        for params in ({"mal_id": "52991", "ep": "1.5"}, {"mal_id": "abc"}, {"mal_id": "52991", "ep": "0"}):
            self.assertEqual(self.client.get("/account/repost/targets", params=params).status_code, 400, params)
        self.assertEqual(self.social.requests, [])


if __name__ == "__main__":
    unittest.main()
