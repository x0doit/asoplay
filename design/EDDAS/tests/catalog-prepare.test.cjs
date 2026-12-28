/*
 * Страница каталога (js/app/catalog.js), пока сервер собирает глубокую страницу: нет первого ответа 2 с или пришло 503
 * с Retry-After — заглушка остаётся, над сеткой строка «Готовим страницу»; ответ и сбой её снимают, строку о жанрах она
 * не затирает. Повтор сам и без предела, пока не придёт ответ; ушли со страницы — ни строки, ни повторов;
 * перечитывание показанной сетки — без строки; 503 без Retry-After — сразу блок сбоя, а плитки разметки сервера при
 * сбое остаются. Часы двух последних проверок подменены (mock.timers из node:test): 2 с не ждут.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 *   node --test design/EDDAS/tests/catalog-prepare.test.cjs
 */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const asUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
// Соседи catalog.js — заглушки: разметки и сети нет; элементы, ответы, сбои, «страница та же» и загрузка сетки (для
// перечитывания) — в globalThis.stand
const IMPORTS = {
  './base.js': 'export const $ = s => globalThis.stand.el(s); export const $$ = () => [];',
  './text.js': 'export const tr = (m, k) => k; export const trGenre = n => n; export const hasCyrillic = () => false;',
  './api.js': 'export const season = () => "winter"; export const SEASON_RU = {}; export const year = () => 2026;\n'
    + 'export const renderCatalogFailure = (g, e) => globalThis.stand.failures.push(e);',
  './cards.js': 'export const renderGrid = (g, data) => { g.drawn = data; };\n'
    + 'export const renderSkeletons = g => { g.skeleton = true; };\n'
    + 'export const serverTiles = () => globalThis.stand.server ?? [];\n'
    + 'export const adoptTiles = (g, tiles) => tiles.length > 0 && (g.ssr = true);',
  './home.js': 'export const setActiveNav = () => {};',
  './genres.js': 'export const getGenres = async () => []; export const CATALOG_TITLES = { search: "Каталог" };',
  './catalog-html.js': 'export const catalogHtml = () => "";',
  './catalog-data.js': 'export const catalogData = () => globalThis.stand.answer();',
  './live-grids.js': 'export const liveGrid = (el, { load }) =>\n'
    + '  (globalThis.stand.load = load)(false, () => globalThis.stand.current);',
  './pager.js': 'export const catalogPathFor = k => k; export const renderPager = () => {};',
  './route.js': 'export const nav = () => {};',
};
const source = readFileSync(join(__dirname, '..', 'js', 'app', 'catalog.js'), 'utf8')
  .replace(/ from "(\.\/[a-z-]+\.js)";/g, (line, path) => {
    assert.ok(path in IMPORTS, `catalog.js imports ${path}: no stand-in here`);
    return ` from "${asUrl(IMPORTS[path])}";`;
  });
const catalog = import(asUrl(source));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Страница с ответами по очереди (ошибка — бросается); seen — перед каждым запросом: заглушка без сетки и строка над
// ней; leaveAt — после этого запроса человек уходит со страницы, пока идёт пауза перед повтором
function stand(answers, leaveAt = 0) {
  const els = {};
  const el = s => (els[s] ??= { textContent: '', hidden: true, innerHTML: '', isConnected: true,
    addEventListener() {}, setAttribute() {}, querySelector: () => null,
    hasAttribute(name) { return name === 'data-ssr-tiles' && this.ssr === true; } });
  const s = globalThis.stand = { el, failures: [], calls: 0, seen: [], current: true, answer: async () => {
    const [grid, note] = [el('#g'), el('#catalogNote')];
    s.seen.push([grid.skeleton === true && !grid.drawn, note.hidden ? '' : note.textContent]);
    const next = answers[s.calls++];
    if (s.calls === leaveAt) setTimeout(() => { s.current = false; }, 0);
    if (next instanceof Error) throw next;
    return next;
  } };
  return s;
}
const failure = (status, retryAfter) => Object.assign(new Error(String(status)), { status, retryAfter });
const data = { data: [{ mal_id: 1 }], pagination: { last_visible_page: 99 }, truncated: false, used: [], ignored: [] };

test('a page the server is still preparing waits under the skeleton, with no limit, until it comes', async () => {
  const { viewCatalog } = await catalog;
  const s = stand([...Array(7).fill(failure(503, 0.001)), data]);
  await viewCatalog('search', 'page=98');
  assert.equal(s.calls, 8);
  assert.deepEqual(s.seen, [[true, ''], ...Array(7).fill([true, 'Готовим страницу'])]);
  assert.deepEqual(s.el('#g').drawn, data.data);
  assert.equal(s.el('#catalogNote').hidden, true);
  assert.deepEqual(s.failures, []);
});

test('leaving the page during the pause ends the repeats', async () => {
  const { viewCatalog } = await catalog;
  const s = stand(Array(50).fill(failure(503, 0.05)), 3);
  await viewCatalog('search', 'page=98');
  await pause(150);
  assert.equal(s.calls, 3);
  assert.deepEqual(s.failures, []);
});

test('the server tiles of a section stay when its answer fails', async () => {
  const { viewCatalog } = await catalog;
  const broken = failure(500, 0);
  const s = stand([broken]);
  s.server = [{}];
  await viewCatalog('top', '');
  assert.deepEqual([s.el('#g').ssr, s.el('#g').skeleton, s.failures], [true, undefined, []]);
});

test('a 503 without Retry-After fails at once', async () => {
  const { viewCatalog } = await catalog;
  const paused = failure(503, 0);
  const s = stand([paused, data]);
  await viewCatalog('search', 'page=98');
  assert.equal(s.calls, 1);
  assert.deepEqual(s.failures, [paused]);
  assert.equal(s.el('#catalogNote').hidden, true);
});

// Всё, что писали в строку над сеткой: так видна и строка, которая показалась и ушла
function writes(s) {
  const el = s.el('#catalogNote');
  const log = [];
  let text = el.textContent;
  Object.defineProperty(el, 'textContent', { get: () => text, set: value => { text = value; log.push(value); } });
  return log;
}
// Ответ, который придёт, когда проверка скажет
const later = () => {
  let settle;
  const answer = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  return [answer, settle];
};
const flush = () => new Promise(resolve => setImmediate(resolve));

test('a slow first answer: the line at 2 s, gone with the answer or a failure; the genres line stays', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { viewCatalog } = await catalog;
  const [slow, answer] = later();
  const s = stand([slow]);
  const log = writes(s);
  const view = viewCatalog('search', 'page=98');
  await flush();
  t.mock.timers.tick(1999);
  assert.deepEqual(log, []);
  t.mock.timers.tick(1);
  assert.deepEqual([log, s.el('#catalogNote').hidden], [['Готовим страницу'], false]);
  answer.resolve({ ...data, ignored: [7] });  // у ответа есть не учтённый жанр: своя строка над сеткой
  await view;
  t.mock.timers.tick(5000);
  assert.deepEqual([log, s.el('#catalogNote').hidden, s.el('#g').drawn], [['Готовим страницу', '', 'Не учтены: 7'],
    false, data.data]);
  const [broken, fail] = later();
  const f = stand([broken]);
  const failLog = writes(f);
  const failed = viewCatalog('search', 'page=97');
  await flush();
  t.mock.timers.tick(3000);
  const down = failure(500, 0);
  fail.reject(down);
  await failed;
  assert.deepEqual([failLog, f.el('#catalogNote').hidden, f.failures], [['Готовим страницу', ''], true, [down]]);
  const [quick, reply] = later();
  const q = stand([quick]);
  const quickLog = writes(q);
  const quickView = viewCatalog('search', 'page=96');
  await flush();
  t.mock.timers.tick(500);
  reply.resolve(data);
  await quickView;
  t.mock.timers.tick(5000);
  assert.deepEqual([quickLog, q.el('#g').drawn], [[], data.data]);
});

test('leaving before 2 s or rereading a shown grid writes no line', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { viewCatalog } = await catalog;
  const [slow, answer] = later();
  const s = stand([slow]);
  const log = writes(s);
  const view = viewCatalog('search', 'page=98');
  await flush();
  t.mock.timers.tick(1000);
  s.current = false;  // ушли со страницы или открыли другие фильтры
  t.mock.timers.tick(5000);
  answer.resolve(data);
  await view;
  assert.deepEqual([log, s.el('#g').drawn], [[], undefined]);
  const [reread, again] = later();
  const r = stand([data, reread]);
  const rereadLog = writes(r);
  await viewCatalog('search', 'page=98');
  const fresh = r.load(true, () => r.current);  // перечитывание показанной сетки
  await flush();
  t.mock.timers.tick(5000);
  again.resolve(data);
  await fresh;
  assert.deepEqual([rereadLog, r.calls], [[], 2]);
});
