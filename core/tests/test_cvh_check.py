"""
Проверка кадра CVH перед выбором плеера озвучки (core/modules/player/cvh_check.py): есть ли в плейлисте видео серии,
как его выбрал бы кадр; один запрос на тайтл, память ответа и отказа, склейка запросов в полёте.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

На проде 29.11.2026 у «Торадоры» и «Клинка» первой шла озвучка AniLibria через CVH, а его плейлист пуст (или 504):
кадр «Видео не найдено», хотя у Kodik серии есть. Выбор плеера — test_cvh_dubs; общее — cvh_harness.
"""
import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from starlette.requests import Request

from core.modules.player import client as player_client, cvh as player_cvh, cvh_check
from core.tests.cvh_harness import BOGUS, CVH, Api, Base, playlist, trip_player_client


def setUpModule():
    """Клиент плеера без подмены — AssertionError, а не выход в сеть."""
    trip_player_client()


class Playlist(Base):
    async def test_episode_with_a_video_plays(self):
        self.assertTrue(await self.check(Api(body=playlist({"episode": 2, "vkId": "77", "voiceStudio": "AniLibria"}))))

    async def test_empty_playlist_204_errors_and_timeout_give_no_video(self):
        cases = {"empty items": Api(body=playlist()), "204": Api(status=204), "504": Api(status=504),
                 "not JSON": Api(raw=b"<html>"), "timeout": Api(body=playlist({"episode": 2, "vkId": "77"}), hang=1.0)}
        with patch.object(cvh_check, "CHECK_TIMEOUT", 0.05):
            for name, api in cases.items():
                with self.subTest(name):
                    cvh_check._seen.clear()
                    self.assertFalse(await self.check(api))

    async def test_a_foreign_charset_or_any_error_is_a_remembered_refusal_not_an_exception(self):
        cases = {"charset=bogus": Api(raw=b'{"items": [{"episode": 2, "vkId": "77"}]}', headers=BOGUS),
                 "any exception": Api(error=RuntimeError("boom"))}
        for name, api in cases.items():
            with self.subTest(name):
                cvh_check._seen.clear()
                self.assertFalse(await self.check(api))
                self.assertFalse(await self.check(api))
                self.assertEqual(len(api.calls), 1)

    async def test_series_without_this_episode_has_no_video_and_a_movie_without_numbers_plays(self):
        series = playlist({"episode": 1, "vkId": "71"}, {"episode": 3, "vkId": "73"})
        self.assertFalse(await self.check(Api(body=series)))
        cvh_check._seen.clear()
        self.assertTrue(await self.check(Api(body=playlist({"vkId": "90", "voiceStudio": "AniFilm"}))))

    async def test_a_fractional_record_is_not_the_whole_episode(self):
        # «1168.5» числом в JSON: int() обрезал бы его до 1168, и кадр взял бы эту запись без видео вместо настоящей
        body = playlist({"episode": 1168.5, "vkId": "", "voiceStudio": "AniLibria"},
                        {"episode": 1168, "vkId": "78", "voiceStudio": "AniLibria"})
        self.assertTrue(await self.check(Api(body=body), CVH.replace("episode=2", "episode=1168")))

    async def test_the_record_the_frame_picks_decides(self):
        # Голоса из адреса нет — кадр берёт первую запись серии (этот выбор не меняем): у неё нет vkId — видео нет
        body = playlist({"episode": 2, "vkId": "", "voiceStudio": "AniDub"},
                        {"episode": 2, "vkId": "78", "voiceStudio": "Dream Cast"})
        self.assertFalse(await self.check(Api(body=body)))
        self.assertTrue(await self.check(Api(body=body), CVH.replace("AnilibriaTV", "Dream%20Cast")))

    async def test_one_request_per_title_a_refusal_asked_again_after_90_s_an_answer_after_10_min(self):
        now = [1000.0]
        with patch.object(cvh_check, "_clock", lambda: now[0]):
            refused = Api(status=504)
            self.assertFalse(await self.check(refused))
            self.assertFalse(await self.check(refused, CVH.replace("episode=2", "episode=3")))  # тот же тайтл
            now[0] += 89
            await self.check(refused)
            self.assertEqual(len(refused.calls), 1)
            now[0] += 2  # 91 с после отказа
            await self.check(refused)
            self.assertEqual(len(refused.calls), 2)
            answers = {"200": Api(body=playlist({"episode": 2, "vkId": "77"})), "204": Api(status=204)}
            for name, answered in answers.items():
                with self.subTest(name):
                    cvh_check._seen.clear()
                    await self.check(answered)
                    now[0] += 599
                    await self.check(answered)
                    self.assertEqual(len(answered.calls), 1)
                    now[0] += 2  # 601 с после ответа
                    await self.check(answered)
                    self.assertEqual(len(answered.calls), 2)

    async def test_requests_in_flight_are_joined(self):
        api = Api(body=playlist({"episode": 2, "vkId": "77"}), hang=0.05)
        with patch.object(player_client, "_send", AsyncMock(side_effect=api.send)):
            self.assertEqual(await asyncio.gather(*(cvh_check.has_video(CVH) for _ in range(5))), [True] * 5)
        self.assertEqual(len(api.calls), 1)

    async def test_an_address_without_a_scheme_is_checked_as_with_https(self):
        # old.yummyani.me даёт кадр «//…»: urlparse берёт у него тот же query — тот же запрос и тот же ответ
        for body, want in ((playlist({"episode": 2, "vkId": "77"}), True), (playlist(), False)):
            with self.subTest(want=want):
                with_https, bare = Api(body=body), Api(body=body)
                cvh_check._seen.clear()
                self.assertEqual(await self.check(with_https), want)
                cvh_check._seen.clear()
                self.assertEqual(await self.check(bare, CVH.removeprefix("https:")), want)
                self.assertEqual(bare.calls, with_https.calls)

    async def test_the_check_asks_exactly_as_the_frame(self):
        check, frame = Api(body=playlist()), Api(body=playlist())
        await self.check(check)
        page = Request({"type": "http", "method": "GET", "headers": [], "path": "/player/frame", "query_string": b""})
        with patch.object(player_client, "_send", AsyncMock(side_effect=frame.send)):
            self.assertIn("Видео не найдено", (await player_cvh._cvh_frame(page, CVH)).body.decode("utf-8"))
        self.assertEqual(check.calls, frame.calls)
        self.assertEqual(check.calls[0][1], player_cvh.api_headers("4224"))


if __name__ == "__main__":
    unittest.main()
