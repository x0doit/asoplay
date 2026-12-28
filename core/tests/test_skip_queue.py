"""
Пропуск опенинга, свой поиск по звуку: ответ /src/skip и правила очереди — без сети, базы и звука.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

/src/skip отдаёт края только при той же длине файла и назначает пересчёт; пока края серии не все, ставит в очередь
N−1…N+2 днём и N−2 ночью, кроме серий с отпечатками. Пределов трафика нет — очередь не стоит, сколько ни скачано;
источник встаёт после отказа и после трёх неудач подряд; панели — кадр admin_changed {tab: "skip"} при смене
состояния, пока поиск идёт — не чаще раза в минуту, выключен — кадров нет. База, ключи источников, закачка и связь
с соцсетью подменены.
"""
import asyncio
import unittest
from datetime import datetime
from unittest import mock

from starlette.requests import Request

from core.api.sections.sources import skip as route
from core.functions import realtime, skip_queue, skip_store, skip_switch, skip_traffic
from core.functions.skip_queue import Item
from core.functions.skip_store import Group, Times
from core.modules.skip import episode, job, net

KEY = "0123456789abcdef0123456789abcdef"
DUB = {"type": "dub", "source": "oldyummy", "iframe_url": "//kodikplayer.com/serial/1/abc/720p", "name": "AniLibria"}
GROUP = Group(52991, "kodik", "anilibria")
NOW = datetime(2026, 12, 25, 12, 0)


def _request() -> Request:
    """Запрос страницы от внешнего адреса."""
    return Request({"type": "http", "method": "GET", "path": "/src/skip", "headers": [], "query_string": b"",
                    "client": ("203.0.113.7", 50000)})


class Answer(unittest.TestCase):
    def test_edges_only_for_the_same_file_and_the_queue_otherwise(self):
        row = Times(905, 1795, 13360, "audio", "audio", 14400, False)
        with mock.patch.object(route.sources, "title_of", return_value="mal:52991"), \
                mock.patch.object(route.sources, "get", return_value=DUB), \
                mock.patch.object(route.site_settings.state, "settings") as settings, \
                mock.patch.object(skip_store, "times") as times, \
                mock.patch.object(skip_store, "printed", return_value=set()) as printed, \
                mock.patch.object(skip_store, "mark_rechecked", return_value=True) as recheck, \
                mock.patch.object(skip_queue, "add", return_value=1) as add, \
                mock.patch.object(skip_queue, "wake"):
            ask = lambda episode, d: asyncio.run(route.skip(_request(), KEY, episode, d, None))  # noqa: E731
            settings.skip = skip_switch.OFF
            self.assertEqual(ask(5, 1440.0)["op"], None)
            times.assert_not_called()  # выключено — базы нет
            settings.skip = skip_switch.parse({"mode": "titles", "titles": [52991]})
            times.return_value = row
            self.assertEqual(ask(5, 1440.6), {"op": [90.5, 179.5], "ed": 1336.0, "duration": 1440.0,
                                              "from": {"op": "audio", "ed": "audio"}, "fixes": True, "mine": None})
            self.assertEqual(ask(5, 1443.5), {"op": None, "ed": None, "duration": 1440.0,
                                              "from": {"op": None, "ed": None}, "fixes": False, "mine": None})
            self.assertEqual(add.call_args.args[:2], (GROUP, [(5, True, "length")]))  # другой файл — пересчёт ночью
            recheck.assert_called_once_with(GROUP, 5)
            add.reset_mock()
            self.assertEqual(ask(5, 1442.0)["op"], None)  # 2 с — ещё не пересчёт
            add.assert_not_called()
            times.return_value = None
            ask(1, 1440.0)  # краёв нет — днём 1, 2, 3: у первой серии N−1 и N−2 нет
            self.assertEqual(add.call_args.args[1], [(1, False, "page"), (2, False, "next"), (3, False, "near")])
            times.return_value, printed.return_value = row._replace(ed_start=None), {4, 5}
            ask(5, 1440.0)  # эндинга нет — соседи без отпечатков: днём 6 и 7, ночью 3
            self.assertEqual(add.call_args.args[1], [(6, False, "next"), (7, False, "near"), (3, True, "near")])
            with self.assertRaises(Exception) as bad:
                asyncio.run(route.skip(_request(), KEY.upper(), 5, 1440.0, None))
            self.assertEqual(bad.exception.status_code, 400)


class Rules(unittest.TestCase):
    def setUp(self):
        skip_traffic.status["stopped"].clear()
        episode._streak.clear()

    def test_no_traffic_limit_and_source_stops(self):
        with mock.patch.object(job, "_daily", mock.AsyncMock()), \
                mock.patch.object(skip_traffic, "spent", return_value=(10 ** 13, 10 ** 14)), \
                mock.patch.object(skip_queue, "take", return_value=[]) as take:
            self.assertFalse(asyncio.run(job._locked(NOW, None)))
        self.assertEqual(skip_traffic.status["state"], "idle")
        take.assert_called_once()  # пределов трафика нет: сколько ни скачано, очередь берёт серии
        item = Item(GROUP, 5, "page", 0)
        with mock.patch.object(episode, "utc_now", return_value=NOW), \
                mock.patch.object(episode.titles, "record", return_value=DUB["iframe_url"]), \
                mock.patch.object(skip_traffic, "spend") as spend, \
                mock.patch.object(skip_queue, "fail") as fail, \
                mock.patch.object(skip_queue, "done") as done, \
                mock.patch.object(episode, "_one", mock.AsyncMock(side_effect=net.Refused("HTTP 403"))):
            self.assertTrue(asyncio.run(episode.run(item, [], {})))
            self.assertEqual(skip_traffic.status["stopped"]["kodik"], datetime(2026, 12, 26, 0, 30))
            fail.assert_not_called()  # отказ — пауза источника, не попытка серии
            episode._one.side_effect = net.Failed("HTTP 502")
            cvh = Item(Group(52991, "cvh", "anilibria"), 5, "page", 0)
            for _ in range(episode.STREAK):
                self.assertNotIn("cvh", skip_traffic.status["stopped"])
                asyncio.run(episode.run(cvh, [], {}))
            self.assertEqual(skip_traffic.status["stopped"]["cvh"], datetime(2026, 12, 26, 0, 30))
            self.assertEqual(fail.call_count, episode.STREAK)
            done.assert_not_called()
            self.assertEqual(spend.call_count, 1 + episode.STREAK)  # скачанное — в трафик при любом исходе

    def test_panel_frame_on_state_change_and_once_a_minute_while_running(self):
        told, clock = [], iter([0, 1, 100, 101, 150, 161, 170, 171])
        with mock.patch.object(job, "time") as fake_time, mock.patch.dict(job._told, {"state": "off", "at": 0.0}), \
                mock.patch.dict(skip_traffic.status, {"state": "off"}), \
                mock.patch.object(realtime.hub.social, "send", side_effect=lambda frame: told.append(
                    (skip_traffic.status["state"], frame)) or True):
            fake_time.monotonic.side_effect = lambda: next(clock)
            for state in ("off", "idle", "idle", "running", "running", "running", "off", "idle"):
                job._state(state)
        frame = {"type": "admin_changed", "tab": "skip"}  # выключен — кадров нет; running — не чаще раза в TICK
        self.assertEqual(told, [("idle", frame), ("running", frame), ("running", frame), ("idle", frame)])


if __name__ == "__main__":
    unittest.main()
