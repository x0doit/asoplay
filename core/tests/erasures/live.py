"""
Живые вкладки стёртого (закрыть после commit, забыть, стереть ещё раз через REPEAT) и кадр панели о жалобах без
автора.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest
from unittest.mock import MagicMock, call, patch

from core.classes import accounts
from core.functions import erasures, friends, realtime, session_people, sessions, video_reports
from core.tests.erasures.lib import PEOPLE, RELEASE, Base, check, person, start


class LiveTabs(Base):
    def test_live_sessions_close_after_commit_and_the_person_is_erased_again(self):
        self.live, timers, forget = {PEOPLE[41]: ["t" * 64]}, [], MagicMock()

        class Timer:
            def __init__(self, delay, fn, args):
                timers.append((delay, fn, args))
                self.daemon = False

            def start(self):
                pass
        with (patch.object(sessions, "on_closed", lambda token, why: self.conn.sql.append(("CLOSE", (token, why)))),
              patch.object(session_people, "forget_user", forget.people),
              patch.object(accounts, "forget", forget.card), patch.object(friends, "forget_friends", forget.friends),
              patch.object(erasures.threading, "Timer", Timer)):
            erasures.run_pass()
        expected = start() + [check(41, 42)] + person(41) + [("CLOSE", ("t" * 64, ""))] + person(42)
        self.assertEqual(self.conn.sql, expected + RELEASE)
        uid = PEOPLE[41]
        self.assertEqual(forget.mock_calls, [call.people(uid), call.card(uid), call.friends(uid)])
        self.assertEqual(timers, [(erasures.REPEAT, erasures._repeat, (uid,))])  # только у того, у кого сессии
        self.conn.sql.clear()
        _, text = self.logged(lambda: erasures._repeat(uid))
        self.assertEqual(self.conn.sql, person(41, cursor=False))  # повтор не сверяет и курсор не трогает
        self.assertIn("Erasure repeat: 29 rows more", text)
        self.fail_on = uid
        _, text = self.logged(lambda: erasures._repeat(uid))  # сбой повтора — в журнал, строки доберут сутки
        self.assertIn("Erasure repeat failed: RuntimeError", text)


class Announce(unittest.TestCase):
    def test_reports_left_without_an_author_are_announced_to_the_panel(self):
        sent, later = [], []

        def at_once(delay, fn, *args):
            later.append(delay)
            fn(*args)
        with (patch.object(realtime.hub, "later_from_thread", at_once),
              patch.object(realtime.hub.social, "send", lambda frame: sent.append(frame) or True)):
            video_reports.changed()  # announce связывает core/functions/realtime.py
        self.assertEqual((later, sent), ([0], [{"type": "admin_changed", "tab": "reports"}]))
