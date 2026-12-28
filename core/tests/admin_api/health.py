"""
Самопроверка в панели (П18): виды плеера и поля источников в обзоре — из снимка автомата и окна зрителей, ручное
сильнее; «Включить снова» — только после дребезга, строка selfcheck и запись журнала одной транзакцией.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/admin_api: вход (core/tests/test_admin_api.py) собирает части по порядку.
"""
import json
import time
from unittest.mock import patch

from fastapi import HTTPException

from core.functions import site_settings
from core.functions.selfcheck import loop, offs, publish, state, window
from core.functions.selfcheck.model import Probe, TitleProbe

from core.tests.admin_api import summary as summary_part  # модулем: иначе его проверки пошли бы и здесь
from core.tests.admin_api.lib import FakeConn, PanelCase

FAILED = Probe((TitleProbe(1535, "fail", "502", 120), TitleProbe(21, "fail", "timeout", 20000)))


class HealthTests(PanelCase):
    answers = summary_part.SummaryTests.answers

    def setUp(self):
        super().setUp()
        for p in (patch.object(site_settings, "state", site_settings._State()),
                  patch.object(publish, "snapshot", publish.Snapshot({}, {}))):
            p.start()
            self.addCleanup(p.stop)

    def test_the_overview_shows_what_the_automaton_sees(self):
        """Вид — из снимка и окна зрителей; Alloha выключена вручную, без пробы; вида нет в снимке — включён, без
        истории; выключенный в панели источник — off_manual без причины; без кадров — auto: false; наша сторона —
        у каждой группы своё время; features.selfcheck не включён — observe."""
        site_settings.state.settings = site_settings.Settings(sources=({"id": "oldyummy", "enabled": False},))
        history = ({"at": 1000, "state": "off_auto", "reason": "probe_failed", "trial": False, "mode": "observe"},)
        publish.snapshot = publish.Snapshot(
            {"players": {"kodik": publish.Seen("off_auto", "probe_failed", False, 1000, False, True, None, history,
                                               (990, FAILED)),
                         "cvh": publish.Seen("on", None, True, 900, True, True, 52991, (), None)},
             "sources": {"oldyummy": publish.Seen("off_auto", "probe_failed", False, 950, False, True, None, (), None),
                         "anilibria": publish.Seen("on", None, False, 0, False, False, None, (), None)}},
            {"players": 950, "sources": 900})
        seen = window.Window()
        for number in range(3):  # успех и две неудачи по разным адресам
            seen.record("player:kodik", number == 0, f"https://kodikplayer.com/seria/{number}/a/720p", time.time() - 60)
        with patch.object(window, "WINDOW", seen):
            health = self.panel.call("GET", "/api/admin/summary").json()["data"]["health"]
        alloha, kodik, cvh, vk = health["players"]
        self.assertEqual({**kodik, "viewers_15m": {**kodik["viewers_15m"], "window_from": 0}}, {
            "kind": "kodik", "state": "off_auto", "reason": "probe_failed", "trial": False, "since": 1000,
            "held": None, "stale_title": None, "history": list(history),
            "probe": {"at": 990, "ok": False, "titles": [
                {"mal_id": 1535, "title": "Тетрадь смерти", "result": "fail", "status": "502", "ms": 120},
                {"mal_id": 21, "title": "Ван-Пис", "result": "fail", "status": "timeout", "ms": 20000}]},
            "viewers_15m": {"attempts": 3, "failures": 2, "addresses_failed": 2, "window_from": 0}})
        self.assertEqual((alloha["kind"], alloha["state"], alloha["probe"]), ("alloha", "off_manual", None))
        self.assertEqual((cvh["trial"], cvh["held"], cvh["stale_title"]), (True, "last", 52991))
        self.assertEqual((vk["state"], vk["since"], vk["history"]), ("on", None, []))
        sources = {item["id"]: item for item in health["sources"]}
        self.assertEqual((sources["oldyummy"]["state"], sources["oldyummy"]["reason"]), ("off_manual", None))
        self.assertEqual((sources["anilibria"]["auto"], sources["yummy_anime"]["auto"]), (False, True))
        self.assertEqual(health["our_side"], [{"since": 950, "what": "players"}, {"since": 900, "what": "sources"}])
        self.assertEqual(health["mode"], "observe")

    def test_reset_after_flapping_writes_the_row_and_the_audit_in_one_transaction(self):
        """Не после дребезга — 409, вид не пробуется (Alloha) — 409, нет такого вида — 404: базы не касаются. Сбой
        базы — 503, в памяти как было. Потом — пробно: строка selfcheck и health.reset в одной транзакции, строка
        журнала сервера одна, панели — admin_changed."""
        groups = state.new_groups(1000)
        kodik = groups["players"].targets["kodik"]
        kodik.state, kodik.reason, kodik.auto_offs = "off_auto", "flapping", [900, 950, 1000]
        tabs, conns = [], []

        def connect():
            """Первое соединение не выходит, следующие — с курсором ответов."""
            conns.append(FakeConn(self.cursor))
            if len(conns) == 1:
                raise HTTPException(503, "database unavailable")
            return conns[-1]
        with patch.multiple(loop, groups=groups, last={}), patch.object(publish, "announce", tabs.append), \
                patch.object(offs, "current", offs.Offs()), patch.object(state, "connect", side_effect=connect), \
                self.assertLogs("asoplay.selfcheck", "INFO") as logs:
            refused = [self.panel.call("POST", f"/api/admin/health/players/{kind}/reset")
                       for kind in ("cvh", "alloha", "x")]
            failed = self.panel.call("POST", "/api/admin/health/players/kodik/reset")
            kept = groups["players"].targets["kodik"]
            self.assertEqual((failed.status_code, kept.state, kept.reason, len(kept.auto_offs)),
                             (503, "off_auto", "flapping", 3))
            again = int(time.time()) - 1  # тот же запрос в ту же секунду панель не повторяет: подпись другая
            done = self.panel.call("POST", "/api/admin/health/players/kodik/reset", ts=again).json()["data"]
        self.assertEqual([(r.status_code, r.json()["error"]["code"]) for r in refused],
                         [(409, "not_flapping"), (409, "not_flapping"), (404, "not_found")])
        self.assertEqual((done["kind"], done["state"], done["trial"], done["history"][-1]["reason"]),
                         ("kodik", "on", True, "reset"))
        row = self.cursor.sql("INSERT INTO aviev_site_settings")
        entry = self.cursor.sql("INSERT INTO aviev_admin_audit")
        self.assertEqual(json.loads(row[0][1][1])["players"]["kodik"]["state"], "on")
        self.assertEqual(entry[0][1][:4], (3, "health.reset", "player:kodik", '{"from": "off_auto (flapping)"}'))
        self.assertEqual((len(row), len(entry), len(conns), conns[-1].committed), (1, 1, 2, True))
        self.assertEqual([m.getMessage() for m in logs.records],
                         ["selfcheck players kodik: off_auto (flapping) -> on (trial)"])
        self.assertEqual(tabs, ["players", "overview"])
