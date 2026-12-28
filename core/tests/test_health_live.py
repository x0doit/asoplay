"""
Живость сервера (/health/live) — ею страница проверяет сервер кадра плеера: 204 без тела и без кеша; ни базы, ни
источников, ни их здоровья она не трогает, даже когда всё это падает; обработчик — не в пуле потоков. /health рядом —
для наблюдения: он ходит в базу.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core.api.sections import health
from core.classes import db


def refuse(*args, **kwargs):
    """Подмена всего, что живость трогать не должна."""
    raise AssertionError("liveness touched the database or the sources")


class HealthLive(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(health.router)
        self.client = TestClient(app)

    def test_live_answers_204_without_a_body_or_a_cache(self):
        resp = self.client.get("/health/live")
        self.assertEqual([resp.status_code, resp.content, resp.headers.get("cache-control")], [204, b"", "no-store"])

    def test_live_does_not_touch_the_database_or_the_sources(self):
        with patch.object(db, "health", refuse), patch.object(db, "connect", refuse), \
                patch.object(health.source_registry, "player_sources", refuse), \
                patch.object(health.source_registry, "player_cooling", refuse), \
                patch.object(health.source_registry, "all_sources", refuse), \
                patch.object(health.source_health, "snapshot", refuse):
            self.assertEqual(self.client.get("/health/live").status_code, 204)

    def test_live_runs_on_the_event_loop_not_in_the_thread_pool(self):
        self.assertTrue(asyncio.iscoroutinefunction(health.health_live))

    def test_full_health_still_asks_the_database(self):
        with patch.object(db, "health", refuse):
            with self.assertRaises(AssertionError):
                self.client.get("/health")


if __name__ == "__main__":
    unittest.main()
