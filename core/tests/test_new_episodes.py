"""
Уведомления «Вышла N-я серия» (АП-Л2) без сети и базы: первый взгляд без рассылки, рост номера — кадр страницам и одна
рассылка (несколько серий — одна новость), срок по Shikimori и шаги опроса, отказы соцсети (повтор, 429, 401/403 раз в
час, 400 без кругов, через 6 часов — брошена), пачки по 1000, дробные номера источника, текст и кадр только вкладкам
тайтла, финал после выхода тайтла, перечитывание записи страницы, отставшей от карточки.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import contextlib
import dataclasses
import json
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from core.classes.as_api import ASApiError
from core.functions import new_episodes as rounds, new_episodes_send as send, new_episodes_source as source
from core.functions import new_episodes_store as store, realtime
from core.functions.new_episodes_source import Card, Found
from core.functions.new_episodes_store import Page, Row
from core.functions.title_completion import FINISHED

T0 = datetime(2026, 12, 24, 12, 0)
FRIEREN = 52991
OTHER = 5114
URL = "https://play.test/anime/52991-frieren/"


class World:
    """Круг с подменами: часы, таблица, записи страниц, карточка, источник, получатели, соцсеть, кадры, паузы и
    перечитывания страниц."""

    def __init__(self, card: Card, found: Found):
        self.now, self.card, self.found = T0, card, found
        self.rows: dict[int, Row] = {}
        self.watched, self.pages, self.rereads = [FRIEREN], {}, []
        self.polls, self.asked, self.frames, self.calls, self.sleeps = 0, [], [], [], []
        self.answers: list = []  # ответы соцсети по очереди; пусто — все «sent»
        self.users = [17, 20]

    def run(self, coro_factory=None) -> None:
        """Один круг (или coro_factory()) под подменами."""
        async def card(mal_id):
            return self.card, True

        async def latest(mal_id, names):
            self.polls += 1
            return self.found

        def call(method, path, body=None, **kwargs):
            self.calls.append(body)
            answer = self.answers.pop(0) if self.answers else {"sent": len(body["users"])}
            if isinstance(answer, Exception):
                raise answer
            return answer

        async def frame(mal_id, episode):
            self.frames.append((mal_id, episode))

        async def sleep(delay):
            self.sleeps.append(delay)

        def reread(mal_id):
            """Перечитывание записи страницы: каталог MAL отдал прежнее, сдвинулось только время записи."""
            self.rereads.append(mal_id)
            if mal_id in self.pages:
                self.pages[mal_id] = dataclasses.replace(self.pages[mal_id], cached_at=self.now)
            return True

        clock = lambda: self.now  # noqa: E731
        with contextlib.ExitStack() as stack:
            for item in (patch.object(store, "watched", lambda: list(self.watched)),
                         patch.object(store, "pages", lambda: dict(self.pages)),
                         patch.object(rounds, "refresh_page", reread),
                         patch.object(store, "rows", lambda: {k: dataclasses.replace(v) for k, v in self.rows.items()}),
                         patch.object(store, "save", lambda row: self.rows.__setitem__(row.mal_id,
                                                                                       dataclasses.replace(row))),
                         patch.object(source, "card", card), patch.object(source, "latest", latest),
                         patch.object(send, "recipients", lambda m, e: (self.asked.append(e), list(self.users))[1]),
                         patch.object(send, "page", return_value=("Фрирен", URL)),
                         patch.object(send.as_api, "call", call), patch.object(realtime.hub, "episodes_event", frame),
                         patch.object(rounds, "utc_now", clock), patch.object(send, "utc_now", clock)):
                stack.enter_context(item)
            asyncio.run(coro_factory() if coro_factory else rounds.run_round(sleep))

    @property
    def row(self) -> Row:
        """Строка тайтла."""
        return self.rows[FRIEREN]


def airing(at: datetime | None, status: str = "ongoing", **more) -> Card:
    """Карточка «Фрирен» со сроком at (more — число серий и день выхода)."""
    return Card(status, at, ("Sousou no Frieren", "Frieren"), **more)


class NewEpisodes(unittest.TestCase):
    def setUp(self):
        send._auth.update(until=float("-inf"), told=float("-inf"))

    def test_first_sight_then_one_frame_and_one_notice(self):
        w = World(airing(T0 + timedelta(days=1)), Found(5, 120))
        w.run()  # первый взгляд — сразу, хоть срок и впереди: номер без рассылки
        self.assertEqual((w.row.episode, w.row.due_at, w.calls, w.frames), (5, T0 + timedelta(days=1), [], []))
        w.now, w.found = T0 + timedelta(hours=2), Found(6, 130)
        w.run()  # срок впереди — источник не спрашивают
        self.assertEqual(w.polls, 1)
        w.now = T0 + timedelta(days=1, minutes=10)
        w.run()
        self.assertEqual((w.polls, w.frames, w.asked), (2, [(FRIEREN, 6)], [6]))
        self.assertEqual(w.calls, [{"users": [17, 20], "text": "Вышла 6-я серия «Фрирен»", "url": URL}])
        self.assertEqual((w.row.episode, w.row.pending, w.row.sent_at, w.row.due_at), (6, None, w.now, None))
        w.found, w.now = Found(9, 150), w.now + timedelta(hours=7)  # без срока — раз в 6 часов; вышло сразу три
        w.run()
        self.assertEqual((w.calls[-1]["text"], w.asked[-1], w.frames[-1]),
                         ("Вышли серии 7–9 «Фрирен»", 9, (FRIEREN, 9)))

    def test_announcements_and_finished_titles_start_nothing(self):
        for status in ("anons", "released"):
            w = World(airing(None, status), Found(5, 120))
            w.run()
            self.assertEqual((w.rows, w.polls), ({}, 0))

    def test_when_the_source_is_asked(self):
        card = airing(T0 + timedelta(days=2))
        row = Row(1, episode=5, checked_at=T0 - timedelta(hours=1), videos=100)
        self.assertFalse(store.plan(row, card, T0))
        self.assertEqual(row.due_at, T0 + timedelta(days=2))  # срок — по карточке
        aired = T0 + timedelta(days=2, minutes=1)
        self.assertTrue(store.plan(row, card, aired))
        row.checked_at = aired
        self.assertEqual([store.plan(row, card, aired + timedelta(minutes=m)) for m in (29, 30)], [False, True])
        row.videos = store.BIG + 1  # большой список — раз в 2 часа
        self.assertEqual([store.plan(row, card, aired + timedelta(minutes=m)) for m in (119, 120)], [False, True])
        late = aired + store.SLOW_AFTER  # 3 дня без серии — раз в 6 часов
        row.checked_at = late - timedelta(hours=5)
        self.assertEqual([store.plan(row, card, late + timedelta(hours=h)) for h in (0, 1)], [False, True])
        nxt = airing(late + timedelta(days=4))  # карточка уже ждёт следующую: срок стоит, пока серия не найдётся
        self.assertEqual([store.plan(row, nxt, late + timedelta(hours=h)) for h in (0, 1)], [False, True])
        self.assertEqual(row.due_at, T0 + timedelta(days=2))
        done = Row(1, episode=12, due_at=T0, checked_at=T0)  # вышел: опрос только в окне после последней серии
        released = airing(None, "released")
        self.assertEqual([store.plan(done, released, T0 + timedelta(days=d, hours=1)) for d in (0, 3)], [True, False])
        missing = Row(1, episode=0, due_at=T0, checked_at=T0)  # у источника нет — раз в 6 часов
        self.assertEqual([store.plan(missing, card, T0 + timedelta(hours=h)) for h in (5, 6)], [False, True])

    def test_the_finale_is_awaited_after_the_release_day(self):
        card = airing(None, "released", episodes=12, released_on=T0.date())
        row = Row(1, episode=11, checked_at=T0 - timedelta(hours=6))  # без срока: 11-я найдена, финала у источника нет
        self.assertTrue(store.plan(row, card, T0))
        row.checked_at = T0  # дальше — раз в 6 часов
        self.assertEqual([store.plan(row, card, T0 + timedelta(hours=h)) for h in (5, 6)], [False, True])
        end = datetime.combine(T0.date(), datetime.min.time()) + timedelta(days=4)  # конец дня выхода и ещё 3 дня
        row.checked_at = end - timedelta(hours=7)
        self.assertEqual([store.plan(row, card, end - timedelta(minutes=m)) for m in (1, 0)], [True, False])
        before = end - timedelta(hours=1)
        for other_row, other_card in ((dataclasses.replace(row, episode=12), card),  # финал уже есть
                                      (dataclasses.replace(row, episode=13), card),  # нумерация у источника сквозная
                                      (row, dataclasses.replace(card, released_on=None))):  # дня выхода нет
            self.assertFalse(store.plan(other_row, other_card, before))

    def test_a_title_page_behind_the_card_is_reread(self):
        w = World(airing(None, "released", episodes=12, released_on=T0.date()), Found(12, 150))
        old = T0 - timedelta(hours=7)
        w.watched, w.pages = [FRIEREN, OTHER], {FRIEREN: Page("Currently Airing", 12, old),
                                                OTHER: Page("Currently Airing", 12, old)}
        with patch.object(rounds, "REREADS", 1):
            w.run()  # предел 1 за круг: одна запись сейчас,
            w.run()  # вторая — в следующем круге: время её записи не сдвинулось
        self.assertEqual((w.rereads, w.rows, w.polls), ([FRIEREN, OTHER], {}, 0))  # вышедшему строку не заводят
        w.now = T0 + timedelta(hours=5)
        w.run()  # каталог MAL отдал прежнее — снова не раньше чем через 6 часов
        w.now = T0 + timedelta(hours=6)
        w.run()
        self.assertEqual(w.rereads, [FRIEREN, OTHER, FRIEREN, OTHER])
        w.watched, w.rereads = [FRIEREN], []
        cases = ((FINISHED, 12, w.card), (FINISHED, 11, w.card), ("Currently Airing", 12, airing(None)))
        for status, total, card in cases:
            w.pages[FRIEREN], w.card = Page(status, total, old), card
            w.run()
        self.assertEqual(w.rereads, [FRIEREN])  # только запись с другим числом серий; у онгоинга не сверяют

    def test_refusals_of_the_social_network(self):
        w = World(airing(None), Found(5, 120))
        w.run()
        w.now, w.found, w.answers = T0 + timedelta(hours=6), Found(6, 120), [ASApiError(503, "unavailable")]
        with self.assertLogs("asoplay.new_episodes", "WARNING"):
            w.run()  # нет связи — рассылка ждёт, источник больше не спрашивают
        w.now, w.answers = w.now + timedelta(minutes=15), [ASApiError(503, "unavailable")]
        w.run()
        self.assertEqual((w.row.episode, w.row.pending, w.polls, len(w.calls), w.frames), (5, 6, 2, 2, [(FRIEREN, 6)]))
        w.now += timedelta(hours=6)
        with self.assertLogs("asoplay.new_episodes", "WARNING") as logs:
            w.run()
        self.assertIn("new episode notice dropped", logs.output[0])
        self.assertEqual((w.row.episode, w.row.pending, w.row.sent_at, len(w.calls)), (6, None, None, 2))
        w.now, w.found, w.answers = w.now + timedelta(hours=6), Found(7, 120), [ASApiError(400, "validation_failed")]
        with self.assertLogs("asoplay.new_episodes", "ERROR"):
            w.run()  # 400 — ошибка AsoPlay: брошена сразу, без кругов
        self.assertEqual((w.row.episode, w.row.pending), (7, None))

    def test_401_waits_an_hour_and_429_waits_retry_after(self):
        w = World(airing(None), Found(5, 120))
        w.run()
        w.now, w.found, w.answers = T0 + timedelta(hours=6), Found(6, 120), [ASApiError(403, "client_forbidden")]
        with self.assertLogs("asoplay.new_episodes", "ERROR"):
            w.run()
        w.now += timedelta(minutes=15)
        w.run()  # в этот час соцсеть не спрашивают
        self.assertEqual((len(w.calls), w.row.pending), (1, 6))
        send._auth["until"] = float("-inf")  # час прошёл
        w.answers = [ASApiError(401, "invalid_client")]
        with self.assertNoLogs("asoplay.new_episodes", "ERROR"):
            w.run()  # отказ снова, но ERROR — не чаще раза в час
        send._auth["until"] = float("-inf")
        w.answers = [ASApiError(429, "rate_limited", retry_after=7), {"sent": 1, "duplicates": 1}]
        with self.assertLogs("asoplay.new_episodes", "INFO") as logs:
            w.run()
        self.assertIn(7, w.sleeps)
        self.assertIn("sent 1, disabled 0, limited 0, duplicates 1, ignored 0", logs.output[-1])
        self.assertEqual((w.row.episode, w.row.pending), (6, None))

    def test_batches_of_a_thousand(self):
        w = World(airing(None), Found(5, 120))
        w.run()
        w.now, w.found, w.users = T0 + timedelta(hours=6), Found(6, 120), list(range(1, 2501))
        w.run()
        self.assertEqual([len(body["users"]) for body in w.calls], [1000, 1000, 500])
        self.assertEqual(w.sleeps.count(send.GAP), 2)

    def test_the_busy_lock_means_no_round(self):
        w = World(airing(None), Found(5, 120))
        with patch.object(store, "take_lock", return_value=None):
            w.run(lambda: rounds.locked_round())
        self.assertEqual((w.rows, w.polls), ({}, 0))

    def test_whole_numbers_of_the_title_with_the_same_mal_id(self):
        class Client:
            async def search(self, name):
                return [{"id": 7, "mal_id": "99"}, {"id": 1512, "mal_id": 21}]

            async def videos(self, anime_id):
                assert anime_id == 1512
                retired = "https://video.sibnet.ru/shell.php?videoid=1"  # снятый хост: такую серию не открыть
                return [{"number": "1167"}, {"number": "1168.5"}, {"number": "1168"}, {"number": None},
                        {"number": "1169", "iframe_url": retired}]

        with patch.object(source.routing, "native", return_value=Client()), patch.dict(source._ids, clear=True):
            self.assertEqual(asyncio.run(source.latest(21, ("One Piece",))), Found(1168, 5))

    def test_text(self):
        self.assertEqual(send.text("Фрирен", 6, 6), "Вышла 6-я серия «Фрирен»")
        long = send.text("Я" * 300, 1180, 1180)
        self.assertEqual((len(long), long[-2:]), (send.TEXT_MAX, "…»"))
        self.assertEqual(send.text("", 6, 8), "Вышли серии 6–8")

    def test_the_frame_goes_only_to_tabs_of_the_title(self):
        class WS:
            def __init__(self):
                self.sent = []

            async def send_json(self, data):
                self.sent.append(data)

        hub = realtime.Hub()
        mine, other = hub.join(WS(), None, "", "203.0.113.5"), hub.join(WS(), None, "", "203.0.113.6")
        objects = [f"asoplay:anime:{FRIEREN}", f"asoplay:episode:{FRIEREN}.5"]
        asyncio.run(hub.handle(mine, json.dumps({"type": "comments.watch", "objects": objects})))
        asyncio.run(hub.handle(other, json.dumps({"type": "comments.watch", "objects": ["asoplay:anime:1"]})))
        asyncio.run(hub.episodes_event(FRIEREN, 6))
        self.assertEqual((mine.ws.sent, other.ws.sent), ([{"type": "episodes", "mal_id": FRIEREN, "episode": 6}], []))


if __name__ == "__main__":
    unittest.main()
