"""
VPN-мост (VLESS или Shadowsocks) и маршрут: сначала напрямую, мост — только для недоступного хоста;
сбой, который покрыл мост, источнику не засчитывается.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Часть core/tests/proxy_resilience: вход (core/tests/test_proxy_resilience.py) собирает части по порядку.
"""
import asyncio
import contextlib
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import HTTPException
from core.api.sections import health as health_section
from core.config import config
from core.functions import source_routing as routing, sources as source_registry
from core.classes import http
from core.classes.sources import oldyummy
from core.classes.vpn import xray as vpn_xray
from core.functions import source_health
from core.tests.proxy_resilience.lib import Steps


class VpnBridgeConfigTests(unittest.TestCase):
    LINK = ("vless://0e9cd2c4-8b2f-4c6d-9d8b-2f2b4c1d7a11@203.0.113.7:443?type=tcp&security=reality"
            "&encryption=none&flow=xtls-rprx-vision&sni=www.example.com&fp=chrome"
            "&pbk=Zm9vYmFyLWtleS1fdGVzdA&sid=6ba85179e30d4fc2&spx=%2F#AsoPlay")
    SS = {"SS_ADDRESS": "198.51.100.9", "SS_PASSWORD": "secret", "SS_PORT": "8388"}

    def build(self, env):
        with patch.dict(os.environ, env, clear=True), patch.object(vpn_xray, "_LEGACY_PATHS", []):
            return vpn_xray.build_config()

    def test_vless_link_replaces_shadowsocks_as_first_outbound(self):
        cfg = self.build({"AV_VPN_URL": self.LINK, **self.SS})
        proxy = cfg["outbounds"][0]
        server = proxy["settings"]["vnext"][0]
        self.assertEqual((proxy["tag"], proxy["protocol"]), ("proxy", "vless"))
        self.assertEqual((server["address"], server["port"]), ("203.0.113.7", 443))
        self.assertEqual(server["users"], [{"id": "0e9cd2c4-8b2f-4c6d-9d8b-2f2b4c1d7a11",
                                            "encryption": "none", "flow": "xtls-rprx-vision"}])
        self.assertEqual(proxy["streamSettings"], {"network": "tcp", "security": "reality", "realitySettings": {
            "serverName": "www.example.com", "fingerprint": "chrome",
            "publicKey": "Zm9vYmFyLWtleS1fdGVzdA", "shortId": "6ba85179e30d4fc2", "spiderX": "/"}})
        self.assertEqual([o["tag"] for o in cfg["outbounds"]], ["proxy", "direct", "block"])
        self.assertNotIn("shadowsocks", json.dumps(cfg))

    def test_broken_link_falls_back_to_shadowsocks(self):
        cfg = self.build({"AV_VPN_URL": "vless://no-host-or-port", **self.SS})
        self.assertEqual(cfg["outbounds"][0]["protocol"], "shadowsocks")
        self.assertEqual(cfg["outbounds"][0]["settings"]["servers"][0]["port"], 8388)

    def test_unsupported_transport_or_missing_key_is_not_half_configured(self):
        self.assertIsNone(self.build({"AV_VPN_URL": self.LINK.replace("type=tcp", "type=ws")}))
        self.assertIsNone(self.build({"AV_VPN_URL": self.LINK.replace("pbk=", "nopbk=")}))

    def test_without_settings_the_bridge_stays_direct(self):
        self.assertIsNone(self.build({}))

    def test_the_bridge_scope_comes_from_the_env_and_shows_in_health(self):
        for env, scope in (({}, "all"), ({"AV_VPN_SCOPE": " Images "}, "images"), ({"AV_VPN_SCOPE": "sources"}, "all")):
            with patch.dict(os.environ, env, clear=True):
                self.assertEqual(config.vpn_scope(), scope)
        quiet = (patch.object(health_section.source_registry, "player_sources", return_value=[]),
                 patch.object(health_section.source_registry, "all_sources", return_value=[]),
                 patch.object(health_section.jikan_catalog, "status", return_value={}),
                 patch.object(health_section.db, "health", return_value={"ok": True}),
                 patch.object(health_section.adblock, "status", return_value={}),
                 patch.object(health_section.site_settings, "public_state", return_value={}),
                 patch.object(health_section.vpn_bridge, "is_active", return_value=True),
                 patch.dict(os.environ, {"AV_VPN_SCOPE": "images"}))
        with contextlib.ExitStack() as stack:
            for item in quiet:
                stack.enter_context(item)
            body = health_section.health()
        self.assertEqual((body["vpn"], body["vpn_scope"]), (True, "images"))

    def test_runtime_config_creates_its_own_folder(self):
        # Папку кеша создаёт и импорт http_cache, но xray на это не полагается: пишет и в папку, которой ещё нет.
        cfg = {"inbounds": [{"protocol": "http", "port": 1}], "outbounds": []}
        with tempfile.TemporaryDirectory() as tmp:
            runtime = Path(tmp) / "missing" / "xray-runtime.json"
            with patch.object(vpn_xray.config, "XRAY_RUNTIME", runtime), \
                    patch.object(vpn_xray, "build_config", return_value=cfg):
                self.assertEqual(vpn_xray.prepare_runtime(), runtime)
            written = json.loads(runtime.read_text(encoding="utf-8"))
        self.assertEqual(written["inbounds"][0]["port"], vpn_xray.VPN_HTTP_PORT)


class RouteFallbackTests(unittest.IsolatedAsyncioTestCase):
    """Direct first; the VPN bridge only for a host that is unreachable directly."""

    async def asyncSetUp(self):
        http._vpn_preferred_until.clear()
        self.direct = Mock(request=AsyncMock(side_effect=httpx.ConnectError("direct down")))
        self.vpn = Mock(request=AsyncMock(return_value=httpx.Response(200, json={"ok": True})))
        self.patches = [patch.object(http, "get_client", new=AsyncMock(return_value=self.direct)),
                        patch.object(http, "get_vpn_client", new=AsyncMock(return_value=self.vpn)),
                        patch.object(http.vpn_bridge, "proxy_url", return_value="http://127.0.0.1:20809")]
        for p in self.patches:
            p.start()

    async def asyncTearDown(self):
        for p in reversed(self.patches):
            p.stop()
        http._vpn_preferred_until.clear()

    async def test_unreachable_host_goes_through_the_vpn_and_is_remembered(self):
        resp = await http.request("GET", "https://api.example.test/a", timeout=httpx.Timeout(10, connect=4))
        self.assertEqual(resp.status_code, 200)
        self.assertLessEqual(self.direct.request.call_args.kwargs["timeout"].connect, 2.5)
        self.assertEqual(http.route_order("api.example.test"), ["vpn", "direct"])
        self.direct.request.reset_mock()
        await http.request("GET", "https://api.example.test/b")
        self.direct.request.assert_not_awaited()

    async def test_reachable_host_never_touches_the_vpn(self):
        self.direct.request.side_effect = None
        self.direct.request.return_value = httpx.Response(200)
        await http.request("GET", "https://api.example.test/a")
        self.vpn.request.assert_not_awaited()
        self.assertEqual(http.route_order("api.example.test"), ["direct", "vpn"])

    async def test_without_the_bridge_only_the_direct_route_exists(self):
        with patch.object(http.vpn_bridge, "proxy_url", return_value=None):
            with self.assertRaises(httpx.ConnectError):
                await http.request("GET", "https://api.example.test/a")
        self.vpn.request.assert_not_awaited()

    async def test_with_the_bridge_kept_for_panel_images_requests_stay_direct_with_their_full_wait(self):
        with patch.object(http.config, "vpn_scope", return_value="images"):
            self.assertEqual(http.route_order("api.example.test"), ["direct"])
            with self.assertRaises(httpx.ConnectError):
                await http.request("GET", "https://api.example.test/a", timeout=httpx.Timeout(10, connect=4))
        self.vpn.request.assert_not_awaited()
        self.assertEqual(self.direct.request.call_args.kwargs["timeout"].connect, 4)  # не урезан до 2,5 под второй путь


class SourceRouteTests(unittest.IsolatedAsyncioTestCase):
    SOURCE = "oldyummy"

    async def asyncSetUp(self):
        http._vpn_preferred_until.clear()
        source_health._STATES.pop(self.SOURCE, None)
        self.bridge = patch.object(routing.vpn_bridge, "proxy_url", return_value="http://127.0.0.1:20809")
        self.bridge.start()

    async def asyncTearDown(self):
        self.bridge.stop()
        http._vpn_preferred_until.clear()
        source_health._STATES.pop(self.SOURCE, None)

    async def test_direct_outage_covered_by_the_vpn_does_not_count_as_a_failure(self):
        calls = []

        async def run(route):
            calls.append(route)
            if route == "direct":
                raise httpx.ConnectTimeout("handshake timed out")
            return ["hit"]

        for _ in range(3):
            self.assertEqual(await routing.source_call(self.SOURCE, "search", run, timeout=2), ["hit"])
        self.assertEqual(calls, ["direct", "vpn", "vpn", "vpn"])
        self.assertTrue(source_health.is_available(self.SOURCE))
        self.assertEqual(source_health._STATES[self.SOURCE].consecutive_failures, 0)

    async def test_hung_direct_route_leaves_time_for_the_vpn(self):
        # Признаки, а не часы (З19.3): прямой путь висит, мост отвечает сразу; срок пути истекает подменой и сдвигает
        # часы source_routing. Прямому — половина срока, мосту — весь остаток, и мост его получает
        steps, calls = Steps(), []

        async def run(route):
            calls.append(route)
            if route == "direct":
                await asyncio.Event().wait()
            return ["hit"]

        with patch.object(routing, "time", steps.time), patch.object(routing, "asyncio", steps.asyncio):
            self.assertIs(routing.time.perf_counter, time.perf_counter)  # задержка для здоровья — на настоящих часах
            found = await asyncio.wait_for(routing.source_call(self.SOURCE, "search", run, timeout=0.8), 5)  # страховка
        self.assertEqual((found, calls), (["hit"], ["direct", "vpn"]))
        self.assertEqual(steps.waits, [0.4, 0.4])                  # wait_for на этом пути — только сроки путей

    async def test_with_the_bridge_kept_for_panel_images_a_source_keeps_its_whole_wait_direct(self):
        # Признаки, а не часы (З19.3): мост держат только для картинок панели — у источника один путь, прямой, и срок
        # ему весь, а не половина, как при двух путях
        steps, calls = Steps(), []

        async def run(route):
            calls.append(route)
            return ["hit"]

        with patch.object(http.config, "vpn_scope", return_value="images"), \
                patch.object(routing, "time", steps.time), patch.object(routing, "asyncio", steps.asyncio):
            found = await asyncio.wait_for(routing.source_call(self.SOURCE, "search", run, timeout=0.8), 5)  # страховка
        self.assertEqual((found, calls), (["hit"], ["direct"]))
        self.assertEqual(steps.waits, [0.8])                       # wait_for на этом пути — только сроки путей

    async def test_both_routes_failing_is_a_502_and_counts_once(self):
        async def run(route):
            raise httpx.ConnectError(f"{route} down")

        with self.assertRaises(HTTPException) as error:
            await routing.source_call(self.SOURCE, "episodes", run, timeout=2)
        self.assertEqual(error.exception.status_code, 502)
        self.assertEqual(source_health._STATES[self.SOURCE].consecutive_failures, 1)

    async def test_native_source_reports_an_unreachable_host_instead_of_an_empty_result(self):
        client = oldyummy.OldYummy()
        try:
            with patch.object(client._client, "get", new=AsyncMock(side_effect=httpx.ConnectError("down"))):
                with self.assertRaises(httpx.ConnectError):
                    await client.search("frieren")
            with patch.object(client._client, "get", new=AsyncMock(return_value=httpx.Response(500))):
                self.assertEqual(await client.search("frieren"), [])
        finally:
            await client.close()


class SourceErrorTests(unittest.IsolatedAsyncioTestCase):
    async def test_source_errors_are_short_502s_and_their_text_stays_in_the_log(self):
        from core.api.sections.sources import media, search
        calls = ((lambda: media.dubs_for_episode("k", "anilibria"), "sources_failed"),
                 (lambda: media.videos("k", "anilibria"), "videos_failed"),
                 (lambda: search.episodes("k", "anilibria"), "episodes_failed"))
        # Ключ — серия (get_sources): ключ другого вида /src/videos отвечает 400 до источника
        with patch.object(source_registry, "get", return_value=Mock(spec=["get_sources"])), \
                patch.object(routing, "source_call", AsyncMock(side_effect=RuntimeError("secret source detail"))):
            for call, code in calls:
                with self.subTest(code=code), self.assertLogs("asoplay", "ERROR") as logs, \
                        self.assertRaises(HTTPException) as error:
                    await call()
                self.assertEqual((error.exception.status_code, error.exception.detail), (502, code))
                self.assertIn("secret source detail", str(logs.records[0].exc_info[1]))
