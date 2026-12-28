"""
Остывающие источники для страницы (H2, часть 2): sources.player_cooling — зеркало player_sources (включённые в панели
и загруженные, в её порядке, без доступных); оба списка — в /health и в состоянии сервера, которое связывает core.py
(кадры hello и status); источник переходит из одного списка в другой одним кадром status, в обе стороны, и кадров от
этого не больше.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import contextlib
import time
import unittest
from unittest.mock import patch

import httpx

from core import core  # noqa: F401 — связывает realtime_social.status_provider, как на сервере
from core.api.sections import health as health_section
from core.classes.vpn import bridge as vpn_bridge
from core.functions import realtime_social, site_settings, source_health, sources
from core.tests.realtime_harness import HubCase

CORE_STATUS = realtime_social.status_provider  # то, что связал core.py, — до подмен HubCase
LOADED = ["a", "b", "c", "d"]  # загружены; «x» включён в панели, но не загружен
ORDER = ["c", "a", "b", "x"]   # порядок панели; «d» выключен


def cool(source):
    """Остудить источник так, как его остужает работа: FAIL_THRESHOLD сбоев связи подряд."""
    for _ in range(source_health.FAIL_THRESHOLD):
        source_health.mark_failure(source, httpx.ConnectError("refused"))


def warm(source):
    """Остывание источника кончилось: его срок прошёл."""
    source_health._state(source).cooldown_until = time.time() - 1


def lists():
    """Оба списка: [источники для плеера, остывающие]."""
    return [sources.player_sources(), sources.player_cooling()]


class Panel:
    """Миксин: панель (ORDER), загруженные источники (LOADED) и чистое здоровье источников на время проверки."""

    def use_panel(self):
        saved = dict(source_health._STATES)
        source_health._STATES.clear()
        self.addCleanup(lambda: (source_health._STATES.clear(), source_health._STATES.update(saved)))
        for item in (patch.object(sources, "all_sources", return_value=list(LOADED)),
                     patch.object(site_settings, "source_order", return_value=list(ORDER)),
                     patch.object(site_settings, "public_state", return_value={}),
                     patch.object(vpn_bridge, "is_active", return_value=False)):
            item.start()
            self.addCleanup(item.stop)


class Lists(Panel, unittest.TestCase):
    def setUp(self):
        self.use_panel()

    def test_cooling_mirrors_the_player_sources_in_the_panel_order(self):
        for source in ("a", "d", "x"):  # «d» выключен, «x» не загружен — их нет ни в одном списке
            cool(source)
        self.assertEqual(lists(), [["c", "b"], ["a"]])

    def test_nothing_cooling_and_everything_cooling(self):
        self.assertEqual(lists(), [["c", "a", "b"], []])
        for source in LOADED:
            cool(source)
        self.assertEqual(lists(), [[], ["c", "a", "b"]])

    def test_a_source_back_from_cooling_leaves_the_cooling_list(self):
        cool("b")
        warm("b")
        self.assertEqual(lists(), [["c", "a", "b"], []])

    def test_health_and_the_core_status_give_both_lists(self):
        cool("a")
        quiet = (patch.object(health_section.jikan_catalog, "status", return_value={}),
                 patch.object(health_section.db, "health", return_value={"ok": True}),
                 patch.object(health_section.adblock, "status", return_value={}))
        with contextlib.ExitStack() as stack:
            for item in quiet:
                stack.enter_context(item)
            body = health_section.health()
        self.assertEqual([body["sources"], body["cooling"]], [["c", "b"], ["a"]])
        self.assertEqual(CORE_STATUS(), {"ok": True, "sources": ["c", "b"], "cooling": ["a"], "site": {}})


class Frames(Panel, HubCase):
    def setUp(self):
        super().setUp()
        self.use_panel()
        item = patch.object(realtime_social, "status_provider", CORE_STATUS)
        item.start()
        self.addCleanup(item.stop)

    def test_a_source_moves_between_the_lists_in_one_frame_each_way(self):
        _, ws = self.connect(1, "Сакура")
        self.run_async(self.hub.broadcast_status())  # первое состояние хаб запоминает без кадра
        cool("a")
        self.run_async(self.hub.broadcast_status())
        self.run_async(self.hub.broadcast_status())  # ничего не поменялось — кадра нет
        warm("a")
        self.run_async(self.hub.broadcast_status())
        frames = [[f["status"]["sources"], f["status"]["cooling"]] for f in ws.events("status")]
        self.assertEqual(frames, [[["c", "b"], ["a"]], [["c", "a", "b"], []]])

    def test_the_hello_status_has_both_lists(self):
        cool("a")
        status = self.hub.status()  # его отдаёт hello (core/api/sections/realtime.py)
        self.assertEqual([status["sources"], status["cooling"]], [["c", "b"], ["a"]])


if __name__ == "__main__":
    unittest.main()
