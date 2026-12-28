/*
 * Каталог в js/app/api.js (api): только встроенный Jikan, фильтры и страницы как у MAL, сбой сети —
 * не пустой ответ. 18+ скрыт только на главной и в подборках: поиск, страницы жанров и каталог
 * (js/app/catalog-data.js) — все тайтлы, «Хентай» и «Эротика» — в списке жанров и без фильтра везде.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const jsDir = join(__dirname, '..', 'js');
const apiModule = readFileSync(join(jsDir, 'app', 'api.js'), 'utf8');
const apiStart = apiModule.indexOf('async function fetchJson');
assert.ok(apiStart >= 0 && apiModule.indexOf('const api = {', apiStart) > apiStart, 'js/app/api.js: fetchJson, then api');
// От fetchJson до конца модуля: импорты выше среза, export снят — в песочнице vm модулей нет
const apiSource = apiModule.slice(apiStart).replace(/^export /gm, '');
// Вход и все части js/app/ — прямого Jikan и запасного каталога нет нигде
const source = ['app.js', ...readdirSync(join(jsDir, 'app')).filter(f => f.endsWith('.js')).map(f => `app/${f}`)]
  .map(f => readFileSync(join(jsDir, f), 'utf8')).join('\n');
const json = value => JSON.parse(JSON.stringify(value));
const asUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
// catalog-data.js с заглушками соседей: api.catalog записывает параметры в globalThis.sent
const dataSource = readFileSync(join(jsDir, 'app', 'catalog-data.js'), 'utf8')
  .replace(' from "./api.js";', ` from "${asUrl('export const api = { catalog: async p => '
    + '(globalThis.sent.push(p), { data: [], pagination: {} }) };')}";`)
  .replace(' from "./genres.js";', ` from "${asUrl('export const _shikiToJikan = x => x; '
    + 'export const ANY_GENRES_MAX = 3; export const _catalogDefaults = () => ({});')}";`);
const response = (value, status = 200) => ({ ok: status < 400, status,
  json: async () => value, text: async () => JSON.stringify(value) });
function harness(responder) {
  const calls = [];
  const context = vm.createContext({ URLSearchParams, AbortController, setTimeout, clearTimeout,
    JIKAN: () => '/jikan', ANILIST: () => '/anilist', BACKEND: '',
    fetch: async (url, options) => { calls.push(url); return responder(url, options); },
  });
  vm.runInContext(apiSource + '\nglobalThis.api = api;', context);
  return { api: context.api, calls };
}
test('filters and pagination keep the original MAL contract', async () => {
  const data = { data: [{ mal_id: 34382 }], pagination: { has_next_page: true, last_visible_page: 2 } };
  const h = harness(() => response(data));
  assert.deepEqual(json(await h.api.catalog({ genres: '26,46', type: 'tv', page: 2 })), data);
  const p = new URLSearchParams(h.calls[0].split('?')[1]);
  assert.equal(p.get('genres'), '26,46');
  assert.equal(p.get('page'), '2');
  assert.equal(p.get('type'), 'tv');
  assert.equal(p.get('sfw'), 'true');
});
test('a response the server did not finish keeps its flag', async () => {
  const data = { data: [], pagination: { has_next_page: false }, truncated: true };  // верх лет start_to, потолок страниц
  const h = harness(() => response(data));
  assert.deepEqual(json(await h.api.catalog({ q: 'love', start_to: '1995-12-31' })), data);
});
test('catalog errors never switch to an unrelated taxonomy', async () => {
  for (const status of [400, 403, 404, 429, 500, 503]) {
    const h = harness(() => response({}, status));
    await assert.rejects(h.api.catalog({ genres: 26 }), e => e.status === status);
    assert.equal(h.calls.length, 1);
  }
});
test('a page the server is still preparing carries its Retry-After', async () => {
  const headers = { get: name => (name === 'retry-after' ? '10' : null) };
  const h = harness(() => ({ ...response({ detail: 'Catalog page is being prepared' }, 503), headers }));
  await assert.rejects(h.api.catalog({ page: 98 }), e => e.status === 503 && e.retryAfter === 10);
});
test('network failure is not converted to empty results', async () => {
  const h = harness(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(h.api.search('Naruto'));
  assert.equal(h.calls.length, 1);
});
test('a real empty search stays empty', async () => {
  const h = harness(() => response({ data: [], pagination: { has_next_page: false } }));
  assert.deepEqual(json(await h.api.search('doesnotexist')), []);
});
test('all primary entry points use the embedded API', async () => {
  const h = harness(() => response({ data: [], pagination: {} }));
  await h.api.top(); await h.api.season(); await h.api.genres();
  await h.api.movies(); await h.api.topPaged(2); await h.api.trending();
  await h.api.details(1535); await h.api.characters(1535); await h.api.recommendations(1535);
  await h.api.random();
  assert.equal(h.calls.length, 10);
  assert.ok(h.calls.every(url => url.startsWith('/jikan/')));
  assert.ok(h.calls.some(url => /seasons\/\d{4}\/(winter|spring|summer|fall)/.test(url)));
});
test('genre list comes from MAL whole, Hentai and Erotica included', async () => {
  const h = harness(() => response({ data: [
    { mal_id: 26, name: 'Girls Love' }, { mal_id: 12, name: 'Hentai' }, { mal_id: 49, name: 'Erotica' }
  ] }));
  assert.deepEqual(json(await h.api.genres()).map(x => x.mal_id), [26, 12, 49]);
});
test('search and genre pages show every title, Hentai and Erotica never get the 18+ filter', async () => {
  const h = harness(() => response({ data: [], pagination: {} }));
  await h.api.search('dxd'); await h.api.byGenre(4);
  for (const genres of ['4', '4,12', 49, '112']) await h.api.catalog({ genres });
  const sfw = h.calls.map(url => new URLSearchParams(url.split('?')[1]).get('sfw'));
  assert.deepEqual(sfw, ['false', 'false', 'true', 'false', 'false', 'true']);
});
test('the catalog and a text search show every title, collections leave 18+ out', async () => {
  const { catalogData } = await import(asUrl(dataSource));
  const sent = globalThis.sent = [];
  const page = (kind, more = {}) => catalogData({ kind, page: 1, q: '', genres: [], ...more });
  await page('search'); await page('search', { genres: ['4'] }); await page('top');
  await page('movies', { typeFixed: true }); await page('trending', { q: 'dxd' });
  await page('season', { genres: ['4', '12'] });
  assert.deepEqual(sent.map(p => p.sfw), ['false', 'false', undefined, undefined, 'false', undefined, undefined]);
  assert.deepEqual(sent.slice(-2).map(p => p.genres), ['4', '12']);  // «любой из» — по запросу на жанр, 12 — в api.js
});
test('frontend has no direct public Jikan URL or catalog fallback', () => {
  assert.ok(!source.includes('api.jikan.moe'));
  assert.ok(!source.includes('anilistCatalog'));
});
