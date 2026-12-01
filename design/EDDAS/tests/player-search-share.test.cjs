/*
 * Поиск у источников (js/player/discovery.js, searchShared): тот же поиск, пока он ждёт ответа, второй раз не
 * уходит — волна rediscover вслед за волной init (З42); после ответа, удачного, пустого или сбоя, — снова на сервер.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness } = require('./player-harness.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
const episode = { num: 1, title: 'Episode 1', key: 'ep-key' };
const found = [{ key: 'title-key', title: 'Frieren', mal_id: 38000 }];

/** Поиски у источников, что ждут ответа: каждый вызов — в calls как «источник|запрос», его год и MAL id — в
 *  extra; answer и fail отвечают всем ждущим вызовам с этим ключом */
function searches() {
  const calls = [], extra = [], waiting = new Map();
  const backendSearch = (q, src, yr, mal) => {
    const key = `${src}|${q}`;
    calls.push(key);
    extra.push([yr, mal]);
    return new Promise((resolve, reject) => waiting.set(key, [...(waiting.get(key) || []), { resolve, reject }]));
  };
  /** Всем ждущим вызовам с ключом key — reply */
  const settle = (key, reply) => {
    const list = waiting.get(key) || [];
    waiting.delete(key);
    assert.ok(list.length, `nothing waits for ${key}`);
    for (const w of list) reply(w);
  };
  return {
    calls, extra, backendSearch,
    answer: (key, rows) => settle(key, w => w.resolve(rows)),
    fail: key => settle(key, w => w.reject(Object.assign(new Error('502'), { status: 502 }))),
  };
}

/** Плеер с этими поисками, сериями источника и названиями; таймеры и uniq — настоящие, рисовать нечего */
function player(s, titles = ['Frieren']) {
  const p = harness({ backendSearch: s.backendSearch, backendEpisodes: async () => [episode] },
    { setTimeout, clearTimeout, uniq: a => [...new Set(a)] });
  p.titles = titles;
  p._renderFoundSource = () => {};
  return p;
}

test('two searches of one source at once send each query once', async () => {
  const s = searches();
  const p = player(s);
  const first = p.discoverBackend('oldyummy');
  const second = p.discoverBackend('oldyummy');
  const other = p.discoverBackend('yummy_anime');
  assert.deepEqual(s.calls, ['oldyummy|Frieren', 'yummy_anime|Frieren']);
  s.answer('oldyummy|Frieren', found);
  s.answer('yummy_anime|Frieren', []);
  assert.deepEqual(await Promise.all([first, second, other]), [true, true, false]);
  assert.deepEqual(s.calls, ['oldyummy|Frieren', 'yummy_anime|Frieren']);
});

test('another year or MAL id is another search', async () => {
  const s = searches();
  const p = player(s);
  const first = p.discoverBackend('oldyummy');
  p.malId = 5114;
  const second = p.discoverBackend('oldyummy');
  p.anime = { year: 2009 };
  const third = p.discoverBackend('oldyummy');
  assert.deepEqual(s.extra, [[2019, 38000], [2019, 5114], [2009, 5114]]);
  s.answer('oldyummy|Frieren', []);
  assert.deepEqual(await Promise.all([first, second, third]), [false, false, false]);
});

test('a rediscovery while the first searches wait sends only the new queries', async () => {
  const s = searches();
  const p = player(s);
  const init = p.discoverWithFallback();
  await tick();
  assert.deepEqual(s.calls.sort(), ['oldyummy|Frieren', 'yummy_anime|Frieren']);
  p.addTitles(['Sousou no Frieren']);
  await tick();
  assert.deepEqual(s.calls.slice(2).sort(), ['oldyummy|Sousou no Frieren', 'yummy_anime|Sousou no Frieren']);
  for (const key of new Set(s.calls)) s.answer(key, []);
  await init;
  for (let i = 0; i < 50 && p._red; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(p._red, false);
  assert.equal(s.calls.length, 4);
});

test('once answered, the same search goes to the server again: after success and after failure', async () => {
  for (const settle of ['success', 'failure']) {
    const s = searches();
    const p = player(s);
    const first = p.discoverBackend('oldyummy');
    if (settle === 'success') s.answer('oldyummy|Frieren', found); else s.fail('oldyummy|Frieren');
    assert.equal(await first, settle === 'success', settle);
    const again = p.discoverBackend('oldyummy', { refresh: true });
    assert.deepEqual(s.calls, ['oldyummy|Frieren', 'oldyummy|Frieren'], settle);
    s.answer('oldyummy|Frieren', found);
    assert.equal(await again, true, settle);
  }
});

test('an empty answer does not hold back the next search', async () => {
  const s = searches();
  const p = player(s);
  const first = p.discoverBackend('oldyummy');
  s.answer('oldyummy|Frieren', []);
  assert.equal(await first, false);
  const next = p.discoverBackend('oldyummy');
  assert.deepEqual(s.calls, ['oldyummy|Frieren', 'oldyummy|Frieren']);
  s.answer('oldyummy|Frieren', found);
  assert.equal(await next, true);
  assert.equal(p.sources['backend:oldyummy'].episodes[0].key, 'ep-key');
});
