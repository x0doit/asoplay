/*
 * Серия из адреса (js/player/progress.js, _resumeIndex): ?ep=N — ссылка ответа в чате серии, она открывает серию и
 * чат; ?ep=N&chat=0 — ссылка «Поделиться» (core/api/sections/repost.py), она открывает серию без чата. Оба
 * параметра из адреса убираются, остальные остаются. Обе ссылки ставят разовую прокрутку к плееру (sources.js).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness } = require('./player-harness.cjs');

/** Страница тайтла, открытая по адресу с query search: с какой серии плеер начнёт, откроет ли чат и куда
 *  переписал адрес */
function open(search) {
  const moved = [];
  const location = { pathname: '/anime/52991-frieren', search, hash: '' };
  const history = { state: null, replaceState: (state, title, url) => moved.push(url) };
  const p = harness({}, { location, history, URLSearchParams });
  delete p._resumeIndex;  // харнесс ставит заглушку: здесь проверяется настоящий метод
  p.episodes = [{ num: 1 }, { num: 2 }, { num: 3 }];
  return { idx: p._resumeIndex(), chat: p._openChatOnce, scroll: p._scrollToPlayerOnce, moved };
}

test('a reply link opens its episode with the chat; the share link with chat=0 opens the episode alone', () => {
  assert.deepEqual(open('?ep=2'), { idx: 1, chat: true, scroll: true, moved: ['/anime/52991-frieren'] });
  assert.deepEqual(open('?ep=2&chat=0&x=1'),
    { idx: 1, chat: false, scroll: true, moved: ['/anime/52991-frieren?x=1'] });
});
