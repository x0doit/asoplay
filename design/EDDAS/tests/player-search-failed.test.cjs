/*
 * Сбой поиска у источников (js/player/discovery.js, gates.js): пустой ответ — «Видео пока не найдено»; все поиски
 * упали, ни один не ответил — «Видео не загрузилось» и «Источники сейчас не отвечают», а не «Ни один источник не
 * отдаёт это аниме». Новый поиск начинает счёт заново: прежний ответ его сбой не прячет. В волне один источник упал,
 * другой ответил пусто — снова «Видео пока не найдено»: один упавший среди ответивших не значит «не отвечают».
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

const fail = async () => { throw Object.assign(new Error('502'), { status: 502 }); };
const NOT_FOUND = 'Источник не найден | Серии появятся, когда аниме добавят в источники.';

test('not found after an empty answer, «do not answer» only when every request of a new search fails', async () => {
  let search = async () => [];
  const overlay = { innerHTML: '', classList: { remove() {} } }, list = { innerHTML: '' };
  const p = harness({ backendSearch: (...args) => search(...args) }, {
    setTimeout, clearTimeout, uniq: a => [...new Set(a)],
    errorPage: ({ title, message }) => `${title} | ${message}`,
    $: selector => ({ '#avPlayerOverlay': overlay, '#avEpisodesList': list })[selector] || null,
  });
  p.titles = ['Frieren'];

  await p.discoverWithFallback();
  p.renderUnavailable();
  assert.match(overlay.innerHTML, /Видео пока не найдено/);
  assert.match(overlay.innerHTML, /Ни один источник не отдаёт это аниме/);
  assert.equal(list.innerHTML, NOT_FOUND);

  search = fail;
  await p.discoverWithFallback();
  p.renderUnavailable();
  assert.match(overlay.innerHTML, /Видео не загрузилось/);
  assert.match(overlay.innerHTML, /Источники сейчас не отвечают\./);
  assert.doesNotMatch(overlay.innerHTML, /Ни один источник/);
  assert.equal(list.innerHTML, 'Серии не загрузились | Источники сейчас не отвечают.');

  // Оба источника харнесса (oldyummy и yummy_anime) — в одной волне: один падает, другой отвечает пусто
  const asked = [];
  search = async (q, src) => { asked.push(src); return src === 'oldyummy' ? fail() : []; };
  await p.discoverWithFallback();
  p.renderUnavailable();
  assert.deepEqual([...new Set(asked)].sort(), ['oldyummy', 'yummy_anime']);
  assert.match(overlay.innerHTML, /Видео пока не найдено/);
  assert.equal(list.innerHTML, NOT_FOUND);
});
