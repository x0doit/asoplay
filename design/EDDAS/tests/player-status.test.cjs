/*
 * Плеер и состояние сервера по живому соединению (js/player/status-watch.js): медленный /health при старте и
 * пустой список источников — не вывод: «Ищем аниме…» / «Ищем серии…» и ожидание кадра status до 70 с; ok по живому
 * соединению — поиск с начала; новые или вернувшиеся источники — поиск по ним, и после плашки тоже; остывающие
 * (cooling) держат вывод; источник спрашивается один раз; «Скоро», клип и скрытый тайтл кадры не трогают.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness } = require('./player-harness.cjs');

/** Плеер «Торадоры» с состоянием сервера st; серии есть только у источников has. Часы: задержки от секунды копятся
 *  в long (wait() их пускает), короткие — сразу; send(status) — кадр status: сначала state, как в app.js, потом
 *  плеер. */
function watched(st, { has = ['oldyummy'], hidden = false } = {}) {
  const listeners = [];
  const long = [];
  const state = { autoNext: true, user: null, backendAvailable: true, backendSources: [], backendCooling: [], ...st };
  const p = harness({}, {
    state, site: { isHidden: () => hidden, isAdult: () => false, sourceOrder: () => [] },
    document: { addEventListener: (type, fn) => { if (type === 'av:status') listeners.push(fn); },
      removeEventListener: (type, fn) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); } },
    setTimeout: (fn, ms) => {
      if (ms >= 1000) { long.push(fn); return long.length; }
      Promise.resolve().then(fn);
      return 0;
    },
    clearTimeout: id => { if (id) long[id - 1] = null; },
  });
  const log = { statuses: [], plates: [], searched: [], rendered: 0 };
  Object.assign(p, {
    anime: { year: 2008 }, titles: ['Toradora'], _askedSources: new Set(),
    status: m => log.statuses.push(m),
    renderUnavailable: msg => log.plates.push(msg || 'Видео пока не найдено'),
    _bindReport() {}, _bindRepost() {}, _isNonAnime: () => false, _premiere: () => null, renderTakedown() {},
    discoverBackend: async src => {
      p._askedSources.add(src);
      log.searched.push(src);
      if (has.includes(src)) p.sources[`backend:${src}`] = { episodes: [{ num: 1 }] };
      return has.includes(src);
    },
    discoverWithFallback: async () => {
      const pool = p._backendSourcePriority().filter(x => state.backendSources.includes(x));
      for (const s of pool) await p.discoverBackend(s);
    },
    _renderFoundSource: () => {
      if (!p.sources[`backend:${p._activeSource}`]?.episodes?.length) return false;
      if (!p._rendered) { p._rendered = true; log.rendered += 1; }
      return true;
    },
  });
  const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };
  const send = async status => {
    Object.assign(state, status);
    listeners.forEach(fn => fn({ detail: status }));
    await settle();
  };
  const wait = async () => { long.splice(0).forEach(fn => fn && fn()); await settle(); };
  return { p, log, state, send, wait, listeners, start: async () => { await p.init(); await settle(); } };
}

const OK = { ok: true, sources: ['yummy_anime', 'oldyummy'], cooling: [] };
const times = (log, src) => log.searched.filter(s => s === src).length;  // сколько раз спрошен источник

test('a slow /health at start is no verdict: «Ищем аниме…»; ok over the live link starts the search', async () => {
  const w = watched({ backendAvailable: false });
  await w.start();
  assert.deepEqual([w.log.statuses.at(-1), w.log.plates], ['Ищем аниме…', []]);
  await w.send({ ...OK, backendAvailable: true, backendSources: OK.sources });
  assert.deepEqual([w.log.rendered, w.log.plates], [1, []]);
});

test('no ok for 70 s — «Бэкенд не запущен»; an ok after that still searches', async () => {
  const w = watched({ backendAvailable: false });
  await w.start();
  await w.wait();
  assert.deepEqual(w.log.plates, ['Бэкенд не запущен']);
  await w.send({ ...OK, backendAvailable: true, backendSources: OK.sources });
  assert.equal(w.log.rendered, 1);
});

test('an empty source list is no verdict: «Ищем серии…», and the source that arrives is searched', async () => {
  const w = watched({ backendSources: [] });
  await w.start();
  assert.deepEqual([w.log.statuses.at(-1), w.log.plates], ['Ищем серии…', []]);
  await w.send({ ...OK, backendSources: ['oldyummy'] });
  assert.deepEqual([times(w.log, 'oldyummy'), w.log.rendered], [1, 1]);
  await w.wait();
  assert.deepEqual(w.log.plates, [], 'the found source ends the wait: no late plate');
});

test('a cooling source keeps the verdict off, and is searched once it is back', async () => {
  const w = watched({ backendSources: ['yummy_anime'], backendCooling: ['oldyummy'] });
  await w.start();
  assert.deepEqual([times(w.log, 'oldyummy'), w.log.plates, w.log.statuses.at(-1)], [0, [], 'Ищем серии…']);
  await w.send({ ...OK, backendSources: OK.sources, backendCooling: [] });
  assert.deepEqual([times(w.log, 'oldyummy'), w.log.rendered], [1, 1]);
});

test('sources there and nothing found — the plate at once; a new source later is still searched, once', async () => {
  const w = watched({ backendSources: ['yummy_anime'] });
  await w.start();
  assert.deepEqual(w.log.plates, ['Видео пока не найдено']);
  const before = w.log.searched.length;
  await w.send({ ...OK, backendSources: ['yummy_anime'] });
  assert.equal(w.log.searched.length, before, 'nothing new — no second search');
  await w.send({ ...OK, backendSources: OK.sources });
  await w.send({ ...OK, backendSources: OK.sources });
  assert.deepEqual([times(w.log, 'oldyummy'), w.log.rendered], [1, 1]);
});

test('«Скоро» and clips (gated), a hidden title and a page left behind ignore the status frames', async () => {
  const gated = watched({ backendSources: [] });
  await gated.start();
  gated.p._gated = true;
  await gated.send({ ...OK, backendSources: OK.sources });
  const hidden = watched({ backendSources: ['yummy_anime'] }, { hidden: true });
  await hidden.start();
  await hidden.send({ ...OK, backendSources: OK.sources });
  assert.deepEqual([gated.log.searched, hidden.log.searched], [[], []]);
  const gone = watched({ backendSources: ['yummy_anime'] });
  await gone.start();
  gone.p.destroy();
  assert.equal(gone.listeners.length, 0);
});

test('the real search marks its source as asked, found or not', async () => {
  const p = harness({ backendSearch: async () => [] });
  p._askedSources = new Set();
  await p.discoverBackend('oldyummy');
  assert.ok(p._askedSources.has('oldyummy'));
});

test('a status that comes while a search runs gets its own pass when the search ends', async () => {
  const w = watched({ backendSources: ['yummy_anime'] });
  await w.start();
  let release;
  const slow = w.p.discoverBackend;
  w.p.discoverBackend = async src => {
    if (src === 'anilibria') await new Promise(r => { release = r; });
    return slow(src);
  };
  const first = w.send({ ...OK, backendSources: ['yummy_anime', 'anilibria'] });  // поиск у anilibria ждёт
  await new Promise(r => setImmediate(r));
  await w.send({ ...OK, backendSources: ['yummy_anime', 'anilibria', 'oldyummy'] });  // пришёл, пока поиск идёт
  release();
  await first;
  await w.send({ type: 'none' });
  assert.deepEqual([times(w.log, 'anilibria'), times(w.log, 'oldyummy'), w.log.rendered], [1, 1, 1]);
});

test('the player listener may come before the app one: the status is read after every listener ran', async () => {
  const w = watched({ backendAvailable: false });
  await w.start();
  // Кадр приходит, а state обновляет слушатель app.js, повешенный позже плеерного — в том же разборе события
  const status = { ...OK, backendAvailable: true, backendSources: OK.sources };
  w.listeners.forEach(fn => fn({ detail: status }));
  Object.assign(w.state, status);
  await w.send({ type: 'none' });
  assert.deepEqual([w.log.rendered, w.log.plates], [1, []]);
});
