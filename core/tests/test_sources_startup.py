"""
Реестр источников видео (core/functions/source_registry.py) грузится при запуске сервера, а не при импорте: импорт приложения не тянет anicli-api,
sources.startup() заполняет SOURCES и NATIVE_SOURCES на месте ровно один раз (и при двух вызовах сразу), а запуск
core.py его зовёт.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from core import core  # noqa: F401 — сборка приложения: связи слоёв до старта, как у сервера
from core import lifecycle as main
from core.functions import source_registry, sources

ROOT = Path(__file__).resolve().parents[2]
PROBE = ("import json, sys; sys.path.insert(0, sys.argv[1]); import core.core; from core.functions import sources; "
         "print(json.dumps({'anicli': sorted(m for m in sys.modules if m.startswith('anicli_api')), "
         "'sources': len(sources.SOURCES), 'native': len(sources.NATIVE_SOURCES)}))")


def fresh_registry():
    """Подмены: реестр пуст и не загружен (словари — те же объекты, очищены на время проверки)."""
    return [patch.object(source_registry, "_loaded", False), patch.dict(sources.SOURCES, clear=True),
            patch.dict(sources.NATIVE_SOURCES, clear=True)]


class SourcesStartup(unittest.TestCase):
    def setUp(self):
        for item in fresh_registry():
            item.start()
            self.addCleanup(item.stop)

    def test_importing_the_whole_app_loads_no_source(self):
        proc = subprocess.run([sys.executable, "-B", "-c", PROBE, str(ROOT)], capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=120)
        self.assertEqual(proc.returncode, 0, proc.stderr[-500:])
        found = json.loads(proc.stdout.strip().splitlines()[-1])
        self.assertEqual(found, {"anicli": [], "sources": 0, "native": 0})
        self.assertNotIn("source loaded", proc.stdout + proc.stderr)

    def test_sources_hands_out_the_registry_itself(self):
        # Реестр живёт в source_registry, снаружи его берут через sources: те же объекты, а не копии
        for name in ("SOURCES", "NATIVE_SOURCES", "ANICLI", "startup", "get_extractor", "all_sources"):
            self.assertIs(getattr(sources, name), getattr(source_registry, name), name)

    def test_startup_fills_the_registry_in_place_once(self):
        anicli, native = sources.SOURCES, sources.NATIVE_SOURCES
        with self.assertLogs("asoplay", "INFO") as logs:
            sources.startup()
        self.assertEqual(set(anicli), set(sources.ANICLI))
        self.assertEqual(set(native), {"oldyummy"})
        self.assertIs(sources.SOURCES, anicli)  # тот же словарь: подмены в проверках его видят
        loaded = [line for line in logs.output if "source loaded" in line]
        self.assertEqual(len(loaded), len(sources.ANICLI) + 1)
        first = dict(sources.SOURCES)
        with self.assertNoLogs("asoplay", "INFO"):
            sources.startup()  # второй раз — ничего
        self.assertTrue(all(sources.SOURCES[name] is first[name] for name in first))

    def test_two_startups_at_once_register_once(self):
        real = source_registry._register
        calls = []

        def slow(name, paths):
            """Регистрация подольше: второй вызов успевает начаться, пока первый не закончил."""
            calls.append(name)
            time.sleep(0.05)
            real(name, paths)
        with patch.object(source_registry, "_register", slow):
            threads = [threading.Thread(target=sources.startup) for _ in range(2)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
        self.assertEqual(sorted(calls), sorted(sources.ANICLI))

    def test_the_server_startup_loads_the_sources(self):
        quiet = [patch.object(main.db, "pool_on"),  # пул соединений проверке не нужен
                 patch.object(main.vpn_bridge, "activate", return_value=False),
                 patch.object(main.vpn_bridge, "start_watchdog"),
                 patch.object(main.site_settings.state, "load"),
                 patch.object(main.title_cache, "bind_loop")]
        quiet += [patch.object(module, "startup", AsyncMock())
                  for module in (main.jikan_catalog, main.adblock, main.player_proxy, main.presence_batch,
                                 main.erasure_schedule, main.realtime, main.as_events_sender, main.lists_sweep,
                                 main.image_upkeep, main.image_cleanup, main.image_schedule)]
        quiet.append(patch.object(main.realtime.hub.social, "start"))
        for item in quiet:
            item.start()
            self.addCleanup(item.stop)
        asyncio.run(main.startup())
        self.assertTrue(source_registry._loaded)
        self.assertEqual(set(sources.SOURCES), set(sources.ANICLI))


if __name__ == "__main__":
    unittest.main()
