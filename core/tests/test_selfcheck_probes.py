"""
Пробы самопроверки (П18) на заглушках, без сети: плееры — Kodik, CVH и VK, источники — скрейпер и свой клиент.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import asyncio
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx

from core.api.sections.sources import probes as source_probes
from core.functions import source_routing, sources
from core.functions.selfcheck import titles
from core.modules.player import client as player_client, hosts, kodik_closed, probes as player_probes

DOC = ("<script>var s = document.createElement('script'); s.type = 'text/javascript';</script>"
       "<script>var urlParams = '{\"d\":\"play.test\",\"d_sign\":\"s1\",\"pd\":\"kodik.info\",\"pd_sign\":\"s2\","
       "\"ref\":\"\",\"ref_sign\":\"s3\"}';</script>"
       "<script>vInfo.type = 'seria'; vInfo.hash = 'h0'; vInfo.id = '7';</script>")
CVH_API = "https://plapi.cdnvideohub.com/api/v1/player/sv/"
MASTER = "https://vkvd1.okcdn.ru/master.m3u8"
# Списки видео oldyummy по номеру MAL: кадр Kodik у обоих тайтлов Kodik, кадры VK — только у 37589
LISTS = {1535: [{"number": "1", "iframe_url": "//kodikplayer.com/seria/1/a/720p"}],
         21: [{"number": "1", "iframe_url": "//kodikplayer.com/seria/2/b/720p"}],
         37589: [{"number": "2", "iframe_url": "//ru.yummyani.me/iframeVK.html?id=-1_3"},
                 {"number": "1", "iframe_url": "https://ru.yummyani.me/iframeVK.html?id=-1_2"}]}


def answer(method, url, status=200, body=""):
    """Ответ апстрима на запрос method url."""
    content = body if isinstance(body, bytes) else (body if isinstance(body, str) else json.dumps(body)).encode()
    return httpx.Response(status, content=content, request=httpx.Request(method, url))


class SelfcheckProbes(unittest.TestCase):
    """Пробы видов плеера и источников."""

    def test_players(self):
        """Kodik: документ → /ftor со ссылками — ok, /ftor 4xx — unknown (адрес и поля собрала проба), документ без
        параметров /ftor — их нет; документ — без Referer, /ftor — от документа. CVH: плейлист и видео — ok, 204 —
        fail. VK: поток и мастер с качествами — ok, кадра VK нет в списке источника — unknown; из списка — серия 1.
        После пробы Kodik — строка о закрытой части (здесь её нет: absent, без запросов, даже если файл рядом); то же
        состояние в следующем круге — без строки, другое — снова строка."""
        sent = []

        async def send(method, url, **kwargs):
            """Ответ по адресу; запрос — в sent: метод, адрес, Referer и форма."""
            sent.append((method, url, (kwargs.get("headers") or {}).get("Referer"), kwargs.get("data")))
            if url.endswith("/ftor") and kwargs["data"]["id"] == "8":
                return answer(method, url, 404)
            routes = {"https://kodikplayer.com/seria/1/a/720p": DOC,
                      "https://kodikplayer.com/seria/2/b/720p": DOC.replace("'7'", "'8'"),
                      "https://kodikplayer.com/ftor": {"links": {"720": [{"src": "x"}]}},
                      CVH_API + "playlist?pub=745&aggr=mali&id=52991": {"items": [{"episode": 1, "vkId": "-1_2"}]},
                      CVH_API + "video/-1_2": {"sources": {"hlsUrl": MASTER}},
                      MASTER: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720.m3u8\n"}
            return answer(method, url, 204) if url.endswith("id=21") else answer(method, url, body=routes[url])

        frames = SimpleNamespace(search=AsyncMock(side_effect=lambda name: [
            {"id": title.mal_id, "mal_id": title.mal_id} for pair in titles.PLAYERS.values() for title in pair
            if title.name == name][:1]), videos=AsyncMock(side_effect=lambda mal_id: LISTS[mal_id]))
        vk_master = AsyncMock(return_value=MASTER)
        absent = kodik_closed._Part()
        absent.state = "absent"
        with patch.object(player_client, "_send", send), patch.object(source_routing, "native", lambda *_: frames), \
                patch.object(hosts, "vk_master", vk_master), patch.dict(player_probes._LISTS, clear=True), \
                patch.object(kodik_closed, "_part", absent), self.assertLogs("asoplay.selfcheck", "INFO") as logs:
            found = {kind: asyncio.run(player_probes.probe(kind, pair)) for kind, pair in titles.PLAYERS.items()}
        got = {kind: [(t.mal_id, t.result, t.status) for t in probe.titles] for kind, probe in found.items()}
        self.assertEqual(got,
                         {"kodik": [(1535, "ok", "200"), (21, "unknown", "ftor 404")],
                          "cvh": [(52991, "ok", "200"), (21, "fail", "playlist empty")],
                          "vk": [(37589, "ok", "200"), (21, "unknown", "no vk frame in the source list")]})
        self.assertEqual([probe.outcome for probe in found.values()], ["ok", "ok", "ok"])
        self.assertIn("INFO:asoplay.selfcheck:selfcheck: kodik_stream absent", logs.output)
        with patch.object(kodik_closed, "_part", absent):  # то же состояние — строки нет, другое — снова строка
            self.assertIsNone(asyncio.run(kodik_closed.round_line()))
            absent.state = "broken"
            self.assertEqual(asyncio.run(kodik_closed.round_line()), "broken")
        self.assertIsNone(player_probes.ftor_params("<html>Kodik</html>"))
        kodik = [item for item in sent if "kodikplayer.com/seria/1/" in item[1] or (item[3] or {}).get("id") == "7"]
        self.assertEqual([item[:3] for item in kodik],
                         [("GET", "https://kodikplayer.com/seria/1/a/720p", None),
                          ("POST", "https://kodikplayer.com/ftor", "https://kodikplayer.com/seria/1/a/720p")])
        self.assertEqual((kodik[1][3]["id"], kodik[1][3]["hash"], kodik[1][3]["d_sign"]), ("7", "h0", "s1"))
        self.assertEqual(vk_master.await_args.args[0], {"oid": "-1", "id": "2", "hash": ""})
        self.assertEqual(frames.search.await_count, 3)  # список тайтла держится: 21 у Kodik и у VK — один поиск

    def test_sources(self):
        """Скрейпер (anilibria): поиск → серии → озвучки → видео — ok без кадра; поиск пуст — fail. Свой клиент
        (oldyummy): видео с кадром — ok и кадры; видео нет — fail."""
        def scraper(name):
            """Результаты поиска скрейпера: у «Фрирен» — тайтл с одной серией и озвучкой без страницы плеера."""
            dub = SimpleNamespace(url="https://aniliberty.top", a_get_videos=AsyncMock(return_value=["v.m3u8"]))
            episode = SimpleNamespace(a_get_sources=AsyncMock(return_value=[dub]))
            anime = SimpleNamespace(a_get_episodes=AsyncMock(return_value=[episode]))
            found = SimpleNamespace(data={}, a_get_anime=AsyncMock(return_value=anime))
            return [found] if name == titles.FRIEREN.name else []

        native = SimpleNamespace(
            search=AsyncMock(side_effect=lambda name: [{"id": len(name), "mal_id": 1}]),
            videos=AsyncMock(side_effect=lambda anime_id: [{"iframe_url": "//kodikplayer.com/seria/1/a/720p"}]
                             if anime_id == len(titles.FRIEREN.name) else []))
        extractor = SimpleNamespace(a_search=AsyncMock(side_effect=scraper))
        with patch.object(source_routing, "extractor", lambda *_: extractor), \
                patch.object(source_routing, "native", lambda *_: native), \
                patch.dict(sources.NATIVE_SOURCES, {"oldyummy": native}):
            found = {name: asyncio.run(source_probes.probe(name, titles.SOURCES[name]))
                     for name in ("anilibria", "oldyummy")}
        self.assertEqual({name: ([(t.mal_id, t.result, t.status) for t in probe.titles], probe.frames)
                          for name, probe in found.items()},
                         {"anilibria": ([(52991, "ok", ""), (21, "fail", "search empty")], False),
                          "oldyummy": ([(52991, "ok", ""), (21, "fail", "videos empty")], True)})


if __name__ == "__main__":
    unittest.main()
