"""
Самопроверка плееров и источников (П18) без сети и базы: весь путь правил §4 на подменённых часах и полная строка
selfcheck.

Автор: Чепела Даниил Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import unittest

from core.functions.selfcheck import rules, state, window
from core.functions.selfcheck.model import Probe, TitleProbe

T0 = 1_765_800_000
ROUND = 300
OK, BAD, HALF = ("ok", "ok"), ("fail", "fail"), ("fail", "ok")


class SelfcheckRules(unittest.TestCase):
    """Правила автомата и его строка."""

    def test_rules_path(self):
        """Весь путь §4 одним сценарием, круг — 5 минут подменённых часов: 3 неудачные пробы → выключен; Д — тайтл
        не проходит 12 кругов, второй проходит; наша сторона — ничего не выключается; включение не раньше 30 минут
        после 3 удачных проб, пробно 15 минут; отказы зрителей в пробе и вне её (по 3 адресам); дребезг до
        «Включить снова»; ручное сильнее; последний работающий удержан, а снятие отметки — тоже смена; Г — источник
        без кадров не трогается."""
        now, seen, manual = T0, window.Window(), set()
        players, sources = state.new_groups(T0)["players"], state.new_groups(T0)["sources"]

        def go(group, results, frames=None):
            """Круг: время вперёд на 5 минут, пробы по двум тайтлам, смены одной строкой каждая."""
            nonlocal now
            now += ROUND
            probes = {name: Probe(tuple(TitleProbe(mal, r) for mal, r in zip((1, 2), rs)), (frames or {}).get(name))
                      for name, rs in results.items()}
            changes = rules.apply_round(group, probes, lambda name, since: seen.stats(name, now, since), manual,
                                        now, "observe")
            return [f"{change.name}:{change.kind}:{change.text}" for change in changes]

        # Kodik не проходит — выключен на третьем круге; у CVH первый тайтл не проходит 12 кругов, второй проходит
        out = [go(players, {"kodik": BAD, "cvh": HALF, "vk": OK}) for _ in range(12)]
        self.assertEqual(out[2], ["kodik:state:on -> off_auto (probe_failed)"])
        self.assertEqual(out[11], ["cvh:stale:stale probe title: 1"])
        self.assertEqual(sum(out, []), out[2] + out[11])
        self.assertEqual(players.targets["kodik"].history, [
            {"at": T0 + 3 * ROUND, "state": "off_auto", "reason": "probe_failed", "trial": False, "mode": "observe"}])
        # Не прошли все три — наша сторона: три круга ничего не выключают и не считаются; VK прошёл — снята
        out = [go(players, {"kodik": BAD, "cvh": BAD, "vk": BAD}) for _ in range(3)]
        self.assertEqual(out, [["cvh:stale:stale probe title: None", ":our_side:our side failing"], [], []])
        self.assertEqual((players.targets["cvh"].fails, players.targets["cvh"].state), (0, "on"))
        self.assertEqual(go(players, {"kodik": OK, "cvh": OK, "vk": OK}), [":our_side:our side passed"])
        # Третья удачная проба подряд, 30 минут прошли — «Включён пробно»; зрители с начала пробы: 2 из 3 — неудачи
        self.assertEqual(go(players, {"kodik": OK, "cvh": OK, "vk": OK}), [])
        self.assertEqual(go(players, {"kodik": OK, "cvh": OK, "vk": OK}),
                         ["kodik:state:off_auto (probe_failed) -> on (trial)"])
        for ok in (False, True, False):
            seen.record("kodik", ok, "https://kodikplayer.com/seria/1/a/720p", now=now + 10)
        self.assertEqual(go(players, {"kodik": OK, "cvh": OK, "vk": OK}),
                         ["kodik:state:on (trial) -> off_auto (viewers_failed)"])
        # Пробы проходят сразу, но включение — только через 30 минут; 15 минут пробно — «Работает»
        out = [go(players, {"kodik": OK, "cvh": OK, "vk": OK}) for _ in range(9)]
        self.assertEqual(out, [[]] * 5 + [["kodik:state:off_auto (viewers_failed) -> on (trial)"], [], [],
                                           ["kodik:state:on (trial) -> on"]])
        # Зрители вне пробы: 6 попыток, половина — неудачи, но по двум адресам → работает; третий адрес → выключен,
        # третье автовыключение за сутки — дребезг
        for ok, address in ((False, "a"), (False, "b"), (False, "a"), (True, "c"), (True, "c"), (True, "c")):
            seen.record("kodik", ok, f"https://kodikplayer.com/seria/{address}", now=now + 10)
        self.assertEqual(go(players, {"kodik": OK, "cvh": OK, "vk": OK}), [])
        seen.record("kodik", False, "https://kodikplayer.com/seria/d", now=now + 10)
        self.assertEqual(go(players, {"kodik": OK, "cvh": OK, "vk": OK}), ["kodik:state:on -> off_auto (flapping)"])
        # Дребезг: пробы проходят час — Kodik выключен до человека. VK выключен вручную и не проходит — не трогается.
        # CVH не проходит, но он последний работающий — удержан
        manual.add("vk")
        out = [go(players, {"kodik": OK, "cvh": BAD if n >= 9 else OK, "vk": BAD}) for n in range(12)]
        self.assertEqual(out, [[]] * 11 + [["cvh:held:probe_failed: the last working, kept on"]])
        with self.assertRaises(rules.NotFlapping):
            rules.reset(players, "cvh", now, "observe")
        self.assertEqual(rules.reset(players, "kodik", now, "observe").text, "off_auto (flapping) -> on (trial)")
        self.assertEqual(players.targets["kodik"].history[-1]["reason"], "reset")
        # CVH прошёл — отметка «последний» снята сменой. Снова не проходит, а Kodik работает — CVH уже не последний и
        # выключается; VK по-прежнему не тронут
        out = [go(players, {"kodik": OK, "cvh": OK if n == 0 else BAD, "vk": BAD}) for n in range(4)]
        self.assertEqual(out, [["cvh:held:released"], [], ["kodik:state:on (trial) -> on"],
                               ["cvh:state:on -> off_auto (probe_failed)"]])
        self.assertEqual(players.targets["vk"].state, "on")
        # Г: AniLibria без кадров не проходит — автомат её не трогает; дала кадры — ведётся как все
        out = [go(sources, {"yummy_anime": OK, "oldyummy": OK, "anilibria": BAD}) for _ in range(3)]
        self.assertEqual(out, [[], [], []])
        self.assertEqual(go(sources, {"yummy_anime": OK, "anilibria": OK}, frames={"anilibria": True}),
                         ["anilibria:frames:gives frames: True"])
        out = [go(sources, {"yummy_anime": OK, "oldyummy": OK, "anilibria": BAD}) for _ in range(3)]
        self.assertEqual(out, [[], [], ["anilibria:state:on -> off_auto (probe_failed)"]])

    def test_full_row(self):
        """Е: полная строка — у каждой цели 50 смен с самой длинной причиной и 3 автовыключения — не больше 48 КБ и
        читается обратно; строка больше 48 КБ не пишется: ошибка в журнал и RowTooBig."""
        groups = state.new_groups(T0)
        longest = max(rules.REASONS, key=len)
        entry = {"at": T0, "state": "off_auto", "reason": longest, "trial": False, "mode": "observe"}
        for group in groups.values():
            for target in group.targets.values():
                target.state, target.reason, target.auto_offs = "off_auto", longest, [T0, T0 + 1, T0 + 2]
                target.history = [dict(entry, at=T0 + n) for n in range(rules.HISTORY)]
        text = state.encode(groups)
        self.assertLessEqual(len(text.encode("utf-8")), state.MAX_BYTES)
        back = state.new_groups(0)
        state.decode(text, back)
        self.assertEqual(back, groups)
        groups["players"].targets["kodik"].history *= 20
        with self.assertLogs("asoplay.selfcheck", "ERROR"), self.assertRaises(state.RowTooBig):
            state.encode(groups)


if __name__ == "__main__":
    unittest.main()
