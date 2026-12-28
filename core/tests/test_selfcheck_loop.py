"""
Круг самопроверки (П18) без сети и базы: сдвиги целей и источники без кадров раз в 6 кругов, тайтлы проб, окно
зрителей по ключам player:<вид>, строки журнала только при смене, строка selfcheck в базу, выключенное — сайту в act,
панели — admin_changed при смене и снимок обзора, замок у другого процесса.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import time
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from core.functions import site_settings
from core.functions.selfcheck import loop, offs, publish, state, titles, window
from core.functions.selfcheck.model import Probe, TitleProbe

KODIK = "https://kodikplayer.com/seria/1/a/720p"


class SelfcheckLoop(unittest.TestCase):
    """Круг проб и его смены."""

    def test_rounds(self):
        """Круг 0 пробует все 7 целей со сдвигом номер × 30 с + до 20 с, круг 1 — без источников без кадров. Отказы
        зрителей по ключу player:cvh выключают CVH в круге 0, три неудачи Kodik — в круге 2: по строке журнала на
        смену, строка selfcheck пишется, в act выключенное уходит сайту (кадр Kodik выключен, медиа — нет), панели —
        admin_changed на смену, а не на пробу. Замок у другого процесса — круга нет, строка журнала одна."""
        calls, delays, announced, tabs = [], [], [], []

        async def players(name, pair):
            """Проба вида: Kodik не проходит, остальные проходят."""
            calls.append((name, pair))
            return Probe(tuple(TitleProbe(t.mal_id, "fail" if name == "kodik" else "ok") for t in pair))

        async def sources(name, pair):
            """Проба источника: проходит, кадры — у yummy_anime и oldyummy."""
            calls.append((name, pair))
            return Probe(tuple(TitleProbe(t.mal_id, "ok") for t in pair), frames=name in ("yummy_anime", "oldyummy"))

        async def sleep(delay):
            """Сдвиг цели — без ожидания."""
            delays.append(delay)

        site = site_settings._State()
        site.settings = site_settings.Settings(features={**site_settings.Settings().features, "selfcheck": True})
        seen = window.Window()
        for number in range(6):  # 6 отказов зрителей CVH по 6 адресам, минуту назад
            seen.record("player:cvh", False, f"https://plapi.cdnvideohub.com/api/v1/player/sv/video/{number}",
                        time.time() - 60)
        taken = SimpleNamespace(close=MagicMock())
        save = MagicMock()
        with patch.multiple(loop, probe_player=players, probe_source=sources, groups={}, last={}, _loaded=False,
                            _busy=False), \
                patch.multiple(state, read=MagicMock(return_value=None), save=save,
                               take_lock=MagicMock(side_effect=[taken, taken, taken, None])), \
                patch.object(site_settings, "state", site), patch.object(offs, "current", offs.Offs()), \
                patch.object(site_settings, "listeners", [announced.append]), patch.object(window, "WINDOW", seen), \
                patch.object(publish, "announce", tabs.append), patch.object(publish, "snapshot", publish.snapshot), \
                self.assertLogs("asoplay.selfcheck", "INFO") as logs:
            rounds = []
            for number in range(4):
                before = len(calls)
                asyncio.run(loop.locked_round(number, sleep))
                rounds.append(len(calls) - before)
            self.assertEqual(rounds, [7, 5, 5, 0])
            self.assertEqual(calls[0], ("kodik", titles.PLAYERS["kodik"]))
            self.assertEqual(calls[3], ("yummy_anime", titles.SOURCES["yummy_anime"]))
            self.assertTrue(all(i * 30 <= delay <= i * 30 + 20 for i, delay in enumerate(delays[:7])), delays[:7])
            self.assertEqual([name for name, _pair in calls[7:12]], ["kodik", "cvh", "vk", "yummy_anime", "oldyummy"])
            self.assertEqual([m.getMessage() for m in logs.records],
                             ["selfcheck players cvh: on -> off_auto (viewers_failed)",
                              "selfcheck players kodik: on -> off_auto (probe_failed)",
                              "selfcheck: rounds run in another process"])
            self.assertEqual(save.call_count, 2)
            stored = json.loads(save.call_args.args[0])["players"]
            self.assertEqual({name: item["state"] for name, item in stored.items()},
                             {"kodik": "off_auto", "cvh": "off_auto", "vk": "on"})
            self.assertEqual(announced, [{"selfcheck"}, {"selfcheck"}])
            self.assertEqual(tabs, ["players", "overview"] * 2)
            self.assertEqual(publish.snapshot.targets["players"]["kodik"].probe[1].outcome, "fail")  # снимок обзора
            self.assertTrue(site_settings.player_off(KODIK))
            self.assertFalse(site_settings.player_cut(KODIK))
            self.assertEqual(taken.close.call_count, 3)
            self.assertEqual(len(loop.last), 7)


if __name__ == "__main__":
    unittest.main()
