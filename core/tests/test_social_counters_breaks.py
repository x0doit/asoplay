"""
Колокольчик вокруг перерывов и отказов (core/functions/social_counters.py, session_counters.py): новая вкладка — числа
из памяти, первая после перерыва (0 → 1 при join) — сначала запрос, старая память не отдаётся; ответ, пришедший без
вкладок или начатый до перерыва, не помнится и не шлётся, а запрос, начатый после перерыва, — верен, даже если перерыв
пришёлся на сон до _due или на рассылку кадра; вкладка без памяти и без запроса в пути (память вытеснена) — спрашивает;
событие о человеке без вкладок — память забыта. Отказ сессии (Refused) — без паузы, переспрос через REASK, следующая
сессия спрашивается; отказали все — память забыта, вкладкам кадр без чисел. Без сети и без базы.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import threading
import unittest
from unittest.mock import patch

from core.functions import session_counters, session_me, social_counters as counters
from core.tests.counters_harness import N2, Base

STALE = {"messages": 3, "notifications": 0, "friend_requests": 0}
FRESH = {"messages": 0, "notifications": 0, "friend_requests": 0}


def messages(frames):
    return [f.get("messages") for f in frames]


class Breaks(Base):
    async def test_a_new_tab_gets_memory_at_once_but_the_first_tab_after_a_break_asks_first(self):
        await self.hub.join(7, 1)
        await self.idle()
        await self.hub.join(7, 2)
        self.assertEqual(len(self.calls), 1)  # вкладки были всё время — числа из памяти, без запроса
        self.assertEqual(self.frames(2)[-1]["notifications"], 5)
        self.hub.close(1), self.hub.close(2)
        self.assertNotIn(7, counters._memory)  # перерыв: событий о нём больше не будет
        self.answers = [N2]
        await self.hub.join(7, 3)
        await self.idle()
        self.assertEqual((len(self.calls), self.frames(3)[-1]["messages"]), (2, 0))

    async def test_memory_left_without_tabs_is_never_given_to_the_first_tab(self):
        counters._memory[7] = STALE  # как ни осталась бы — у человека без вкладок она уже не верна
        self.answers = [FRESH]
        await self.hub.join(7, 1)
        await self.idle()
        self.assertEqual(messages(self.frames(1)), [0])

    async def test_an_answer_after_the_last_tab_closed_is_not_kept_and_two_restored_tabs_ask_again(self):
        self.gate, self.answers = threading.Event(), [STALE, FRESH]
        await self.hub.join(7, 1)
        await self.until(lambda: len(self.calls) == 1)  # запрос в пути: его держат ворота
        self.hub.close(1)  # последняя вкладка закрылась, пока он шёл
        self.gate.set()
        await self.idle()
        self.assertEqual((counters._memory, self.frames()), ({}, []))  # ответ без вкладок — ни в память, ни в кадр
        await self.hub.join(7, 2), await self.hub.join(7, 3)  # браузер восстановил две вкладки разом
        await self.idle()
        self.assertEqual(len(self.calls), 2)
        self.assertEqual((messages(self.frames(2)), messages(self.frames(3))), ([0], [0]))

    async def test_a_request_started_before_the_break_does_not_count(self):
        self.gate, self.answers = threading.Event(), [STALE, FRESH]
        await self.hub.join(7, 1)
        await self.until(lambda: len(self.calls) == 1)  # запрос в пути: его держат ворота
        self.hub.close(1)
        await self.hub.join(7, 2), await self.hub.join(7, 3)  # вернулся двумя вкладками, а старый запрос ещё идёт
        self.gate.set()
        await self.idle()
        self.assertEqual(len(self.calls), 2)  # после старого — ещё один
        self.assertEqual((messages(self.frames(2)), messages(self.frames(3))), ([0], [0]))

    async def test_a_break_while_the_round_waits_for_due_keeps_the_new_tab_s_answer(self):
        self.gate = threading.Event()
        with patch.object(counters, "DELAY", 60.0):  # срок _due сам не выйдет: сон круга обрывает проверка (cut)
            await self.hub.join(7, 1)
            await self.until(lambda: len(self.calls) == 1)  # запрос первой вкладки в пути
            counters.changed(self.hub, [7])  # visible: следующий — не раньше DELAY
            self.gate.set()
            await self.until(lambda: len(self.timers.slept) == 1,  # круг уснул до _due — других снов тут нет
                             why=lambda: f"the module slept {len(self.timers.slept)} times, not once till _due")
            self.answers = [FRESH]  # ответ пришёл, круг спит до _due
            self.hub.close(1)  # F5 во время сна
            await self.hub.join(7, 2)
            self.assertEqual(self.timers.cut(), 1)  # срок _due вышел: круг просыпается
            await self.idle()
        self.assertEqual((len(self.calls), messages(self.frames(2))), (2, [0]))  # запрос после перерыва — верен

    async def test_a_break_while_the_frame_goes_out_still_ends_with_fresh_numbers(self):
        release, send, sending = asyncio.Event(), self.hub._to_people, []

        async def slow(user_ids, frame):
            sending.append(frame)
            await release.wait()
            await send(user_ids, frame)
        self.hub._to_people = slow
        await self.hub.join(7, 1)
        await self.until(lambda: sending)  # ответ пришёл, кадр уходит: его держит медленная отправка
        self.answers = [FRESH]
        self.hub.close(1)
        await self.hub.join(7, 2)
        release.set()
        await self.idle()
        self.assertEqual((len(self.calls), messages(self.frames(2))[-1]), (2, 0))

    async def test_a_tab_without_memory_and_without_a_request_asks(self):
        await self.hub.join(7, 1)
        await self.idle()
        counters._memory.clear()  # вытеснена сверх CACHE_MAX
        await self.hub.join(7, 2)
        await self.idle()
        self.assertEqual((len(self.calls), self.frames(2)[-1]["notifications"]), (2, 5))

    async def test_an_event_about_a_person_without_tabs_forgets_the_memory(self):
        await self.hub.join(7, 1)
        await self.idle()
        del self.hub.by_user[7]  # пауза GRACE: вкладок нет, а соцсеть ещё шлёт о нём события
        counters.changed(self.hub, [7])
        self.assertNotIn(7, counters._memory)


class Refusals(Base):
    async def test_a_refused_session_is_not_paused_and_is_asked_again_after_reask(self):
        self.answers = [session_me.Refused(403)]
        with patch.object(session_counters, "REASK", 60.0):  # срок отказа сам не выйдет: «вышел» — по слову проверки
            await self.hub.join(7, 1)
            # отказ: ждёт ровно один переспрос
            self.assertEqual(len(await self.idle(pending_ok=counters._ask)), 1)
            self.assertEqual((len(self.calls), session_me._paused, counters._retrying[0]), (1, {}, False))
            counters.changed(self.hub, [7])  # событие до срока: эту сессию ещё не спрашивают
            waiting = await self.idle(pending_ok=counters._ask)
            self.assertEqual((len(waiting), len(self.calls)), (1, 1))  # событие разобрано, переспрос — один
            self.expire(waiting[0])  # срок вышел — спросили снова и получили числа
            await self.idle()
        self.assertEqual((len(self.calls), self.frames(1)[-1]["notifications"]), (2, 5))
        self.assertEqual(counters._reask, {})

    async def test_when_every_session_refuses_the_old_numbers_go_and_tabs_get_a_frame_without_them(self):
        await self.hub.join(7, 1)
        await self.idle()
        self.answers = [session_me.Refused(403)]
        with patch.object(session_counters, "REASK", 60.0):  # срок отказа сам не выйдет за проверку
            counters.changed(self.hub, [7])
            # все отказали: ждёт ровно переспрос
            self.assertEqual(len(await self.idle(pending_ok=counters._ask)), 1)
            await self.hub.join(7, 2)  # новая вкладка того же визита — без старой памяти
            # новая вкладка: переспрос снят и поставлен снова — один
            self.assertEqual(len(await self.idle(pending_ok=counters._ask)), 1)
            self.assertEqual(self.frames(1), [counters.frame({"messages": 2, "notifications": 5, "friend_requests": 1}),
                                              {"type": "counters"}])
            self.assertEqual((self.frames(2), counters._memory, len(self.calls)), ([], {}, 2))
            self.hub.close(1), self.hub.close(2)  # перерыв снимает таймер переспроса
        self.assertEqual(counters._reask, {})

    async def test_another_session_is_still_asked_and_a_new_visit_asks_the_refused_one_again(self):
        self.answers = [session_me.Refused(403)]
        with patch.object(session_counters, "REASK", 60.0):  # срок отказа сам не выйдет за проверку
            await self.hub.join(7, 1, session="unconfirmed")
            # «unconfirmed» отказала: ждёт ровно её переспрос
            self.assertEqual(len(await self.idle(pending_ok=counters._ask)), 1)
            await self.hub.join(7, 2, session="phone")  # вход с другого устройства
            # «phone» ответила: переспроса нет
            self.assertEqual(len(await self.idle(pending_ok=counters._ask)), 0)
            self.assertEqual([call[0] for call in self.calls], ["unconfirmed", "phone"])
            self.hub.close(1), self.hub.close(2)
            self.answers = [session_me.Refused(403)]
            await self.hub.join(7, 3, session="unconfirmed")  # новый визит — один раз снова
            # новый визит: «unconfirmed» снова отказала — один переспрос
            self.assertEqual(len(await self.idle(pending_ok=counters._ask)), 1)
            self.hub.close(3)
        self.assertEqual([call[0] for call in self.calls], ["unconfirmed", "phone", "unconfirmed"])


if __name__ == "__main__":
    unittest.main()
