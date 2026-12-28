/*
 * Поиск и серии у источников (js/player/discovery.js, searchShared и episodesShared): тот же запрос, пока он ждёт
 * ответа, второй раз не уходит — волна rediscover вслед за волной init (З42), а с общим поиском и общим ключом — те же
 * серии; после ответа, удачного, пустого или сбоя, — снова на сервер.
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

const tick = () => new Promise(resolve => setImmediate(resolve));
const episode = { num: 1, title: 'Episode 1', key: 'ep-key' };
const found = [{ key: 'title-key', title: 'Frieren', mal_id: 38000 }];

/** Запросы к серверу, что ждут ответа: каждый вызов — в calls под ключом keyOf(аргументы), extraOf(аргументы) — в
 *  extra; answer и fail отвечают всем ждущим вызовам с этим ключом */
function requests(keyOf, extraOf = () => []) {
  const calls = [], extra = [], waiting = new Map();
  const call = (...args) => {
    const key = keyOf(...args);
    calls.push(key);
    extra.push(extraOf(...args));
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
    calls, extra, call,
    answer: (key, rows) => settle(key, w => w.resolve(rows)),
    fail: key => settle(key, w => w.reject(Object.assign(new Error('502'), { status: 502 }))),
  };
}
// Поиски: ключ «источник|запрос», в extra — год и MAL id; серии: ключ «источник|ключ найденного»
const searches = () => {
  const r = requests((q, src) => `${src}|${q}`, (q, src, yr, mal) => [yr, mal]);
  return { ...r, backendSearch: r.call };
};
const episodesOf = () => requests((key, src) => `${src}|${key}`);

/** Плеер с этими поисками, сериями (e — ждущие; без него серии отвечают сразу) и названиями; таймеры и uniq —
 *  настоящие, рисовать нечего */
function player(s, titles = ['Frieren'], e = null) {
  const p = harness({ backendSearch: s.backendSearch, backendEpisodes: e ? e.call : async () => [episode] },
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

test('two discoveries that found the title by one search share one episodes request', async () => {
  const s = searches(), e = episodesOf();
  const p = player(s, ['Frieren'], e);
  const first = p.discoverBackend('oldyummy');
  const second = p.discoverBackend('oldyummy');
  s.answer('oldyummy|Frieren', found);
  await tick();
  assert.deepEqual(e.calls, ['oldyummy|title-key']);
  e.answer('oldyummy|title-key', [episode]);
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(e.calls, ['oldyummy|title-key']);
});

test('once answered, the episodes go to the server again: after success and after failure', async () => {
  for (const settle of ['success', 'failure']) {
    const s = searches(), e = episodesOf();
    const p = player(s, ['Frieren'], e);
    const first = p.discoverBackend('oldyummy');
    s.answer('oldyummy|Frieren', found);
    await tick();
    if (settle === 'success') e.answer('oldyummy|title-key', [episode]); else e.fail('oldyummy|title-key');
    assert.equal(await first, settle === 'success', settle);
    const again = p.discoverBackend('oldyummy', { refresh: true });
    s.answer('oldyummy|Frieren', found);
    await tick();
    assert.deepEqual(e.calls, ['oldyummy|title-key', 'oldyummy|title-key'], settle);
    e.answer('oldyummy|title-key', [episode]);
    assert.equal(await again, true, settle);
  }
});

test('the same key at another source is another episodes request', async () => {
  const s = searches(), e = episodesOf();
  const p = player(s, ['Frieren'], e);
  const a = p.discoverBackend('oldyummy');
  const b = p.discoverBackend('yummy_anime');
  s.answer('oldyummy|Frieren', found);
  s.answer('yummy_anime|Frieren', found);
  await tick();
  assert.deepEqual([...e.calls].sort(), ['oldyummy|title-key', 'yummy_anime|title-key']);
  e.answer('oldyummy|title-key', [episode]);
  e.answer('yummy_anime|title-key', [episode]);
  assert.deepEqual(await Promise.all([a, b]), [true, true]);
});

test('an empty episodes answer does not hold back the next request', async () => {
  const s = searches(), e = episodesOf();
  const p = player(s, ['Frieren'], e);
  const first = p.discoverBackend('oldyummy');
  s.answer('oldyummy|Frieren', found);
  await tick();
  e.answer('oldyummy|title-key', []);
  assert.equal(await first, false);  // нашёлся, а серий нет
  const next = p.discoverBackend('oldyummy');
  s.answer('oldyummy|Frieren', found);
  await tick();
  assert.deepEqual(e.calls, ['oldyummy|title-key', 'oldyummy|title-key']);
  e.answer('oldyummy|title-key', [episode]);
  assert.equal(await next, true);
});
