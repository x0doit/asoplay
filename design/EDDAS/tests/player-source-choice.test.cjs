/*
 * Выбор источника (js/player/discovery.js): меньше |число серий − число на MAL|, при равенстве — порядок источников;
 * ответы в любом порядке дают один источник, опрос готового источника (sources.js) решение волны не обходит.
 * Спиннер гаснет, когда озвучек нет и грузить больше нечего
 * (js/player/playback.js, player.js).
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

const order = ['yummy_anime', 'oldyummy', 'anilibria', 'sameband'];
const site = { isHidden: () => false, isAdult: () => false, sourceOrder: () => order };
const tick = () => new Promise(resolve => setImmediate(resolve));

/** Поиск по волнам с ручными ответами источников и ручными таймерами: answer(src, n) — у источника n серий (0 —
 *  нет), timers — заведённые ожидания { ms, fire } */
function search(malEpisodes, sources = ['yummy_anime', 'oldyummy']) {
  const waits = new Map(), timers = [];
  const setTimeout = (fn, ms) => { timers.push({ ms, fire: fn, cleared: false }); return timers.length; };
  const clearTimeout = id => { if (timers[id - 1]) timers[id - 1].cleared = true; };
  const p = harness({}, { site, state: { backendSources: sources }, setTimeout, clearTimeout });
  p.anime = { year: 2007, episodes: malEpisodes };
  p._renderFoundSource = () => true;
  p.discoverBackend = src => new Promise(resolve => waits.set(src, resolve));
  const answer = async (src, n) => {
    if (n) p.sources[`backend:${src}`] = { episodes: Array.from({ length: n }, (_, i) => ({ num: i + 1 })) };
    waits.get(src)(!!n);
    await tick();
  };
  return { p, answer, timers, done: p.discoverWithFallback() };
}

test('both answer orders give the source with the episode count closest to MAL', async () => {
  for (const first of ['yummy_anime', 'oldyummy']) {
    const s = search(2);
    await tick();
    const counts = { yummy_anime: 2, oldyummy: 37 };
    const second = first === 'yummy_anime' ? 'oldyummy' : 'yummy_anime';
    await s.answer(first, counts[first]);
    // Опрос готового источника (init, status-watch) ждёт решения волны; ясный исход она берёт сама и сразу
    assert.equal(s.p._adoptAnyReadySource(), first === 'yummy_anime', `poll after the first answer: ${first}`);
    await s.answer(second, counts[second]);
    await s.done;
    assert.equal(s.p._activeSource, 'yummy_anime', `first answer: ${first}`);
  }
});

test('no dubs, no other source: «Ищем у другого источника…», then «Озвучки не найдены» without a spinner', async () => {
  const p = harness();
  const messages = [];
  Object.assign(p, {
    episodes: [{ num: 3, name: 'Episode 3', key: 'k3', _src: 'oldyummy' }],
    closeEpisodeUnwatchConfirm() {}, _armFallback() {}, _rememberTabEpisode() {}, _chatEpisode() {}, renderDubs() {},
    status: (text, options) => messages.push([text, options?.done === true]),
    _loadEpisodeDubs: async () => [],
    _tryAlternativeSourceForEpisode: async () => null,
  });
  await Object.getPrototypeOf(p).playEpisode.call(p, 0);
  assert.deepEqual(messages, [
    ['Загружаем озвучки для 3-й серии…', false], ['Ищем у другого источника…', false], ['Озвучки не найдены', true],
  ]);

  const spinner = { hidden: false };
  const overlay = { querySelector: sel => (sel === '.spinner' ? spinner : null), classList: { remove() {} } };
  const shown = harness({}, { $: sel => (sel === '#avPlayerOverlay' ? overlay : { textContent: '' }) });
  shown.status('Озвучки не найдены', { done: true });
  assert.equal(spinner.hidden, true);
  shown.status('Загружаем озвучки для 4-й серии…');
  assert.equal(spinner.hidden, false);
});
