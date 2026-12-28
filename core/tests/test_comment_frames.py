"""
Кадр «comment» с самим комментарием (Е7): при added соцсеть кладёт в событие client_comment вид гостя (поле comment,
clients.md 9.2); сервер передаёт его вкладкам в кадре, только если id и объект совпадают с событием, — иначе кадр
уходит без поля, как раньше. Чтений соцсети на событие нет. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import patch

from core.classes import as_api
from core.tests.realtime_harness import HubCase

OBJECT = "asoplay:anime:52991"
# Событие — пример из clients.md 9.2 (поле comment при added — с 25.12.2026)
EVENT = {"object": OBJECT, "comment_id": 812, "thread": None, "moment": None, "action": "added"}


def guest_view(**changes):
    """ClientComment глазами гостя (clients.md 12): liked — false, в can всё false."""
    view = {"id": 812, "object": OBJECT, "author": {"id": 17, "name": "Сакура"}, "text": "Лучшее аниме сезона",
            "date": 1793358344, "thread": None, "moment": None, "reply_to": None, "replies_count": 0,
            "likes_count": 0, "liked": False, "can": {"delete": False, "reply": False, "report": False}}
    return {**view, **changes}


class CommentInFrame(HubCase):
    def setUp(self):
        super().setUp()
        self.guest, self.guest_ws = self.connect(0, "")
        self.person, self.person_ws = self.connect(1, "Сакура")
        for conn in (self.guest, self.person):
            self.frame(conn, type="comments.watch", objects=[OBJECT])

    def sent(self, event):
        """Кадры «comment», что получили гость и вошедший на событие event; чтений соцсети при этом нет."""
        self.guest_ws.sent.clear()
        self.person_ws.sent.clear()
        with patch.object(as_api, "call") as call:
            self.run_async(self.hub.on_social_event("client_comment", event, []))
        self.assertEqual(call.call_count, 0, "no social network reads on an event")
        return self.guest_ws.events("comment"), self.person_ws.events("comment")

    def test_the_guest_view_with_the_same_id_and_object_goes_in_the_frame_to_every_tab(self):
        guest, person = self.sent(dict(EVENT, comment=guest_view()))
        self.assertEqual(guest, [{"type": "comment", **EVENT, "comment": guest_view()}])
        self.assertEqual(person, guest, "the same frame: a signed-in tab still reads its own view itself")

    def test_a_foreign_id_or_object_a_non_dict_or_another_action_drops_the_field(self):
        dropped = [
            dict(EVENT, comment=guest_view(id=813)),
            dict(EVENT, comment=guest_view(id=True), comment_id=1),
            dict(EVENT, comment=guest_view(object="asoplay:anime:52992")),
            dict(EVENT, comment=[guest_view()]),
            dict(EVENT, comment="812"),
            dict(EVENT, action="liked", likes_count=3, comment=guest_view()),
            dict(EVENT, action="deleted", comment=guest_view()),
            EVENT,
        ]
        for event in dropped:
            with self.subTest(event=event):
                guest, person = self.sent(event)
                self.assertEqual(len(guest), 1, "the frame itself still goes")
                self.assertNotIn("comment", guest[0])
                self.assertEqual(person, guest)


if __name__ == "__main__":
    unittest.main()
