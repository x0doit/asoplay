/*
 * Плитки разметки сервера (js/app/cards.js serverTiles, adoptTiles, placeCards): новая сетка перенимает их вместо
 * заглушек; первая отрисовка поверх них оставляет карточки с теми же mal_id, вешает на них заранее запрос /full при
 * наведении и сразу спрашивает названия Shikimori для всех, а пометка data-ssr-tiles снимается; без плиток сервера
 * сетка не тронута.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..). Импорты cards.js подменяются: text.js —
 * настоящий, base.js, state.js, api.js и ../shared/site.js — заглушки ниже. Документа нет: плитка — объект с data-mal.
 *   node --test design/EDDAS/tests/server-tiles.test.cjs
 */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const read = file => readFileSync(join(__dirname, '..', 'js', 'app', file), 'utf8');
const asUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const IMPORTS = {
  './text.js': read('text.js'),
  './base.js': [
    'export const SHIKI_ORIGIN = "https://shikimori.test";',
    'export const JIKAN = () => "/proxy/jikan";',
    'export const imgUrl = u => u;',
    'export const $ = (s, r) => r.querySelector(s);',
    'export const $$ = (s, r) => [...r.querySelectorAll(s)];',
    'export const esc = (s = "") => String(s);',
    'export const errorPage = () => "<p>empty</p>";',
  ].join('\n'),
  './state.js': 'export const state = { backendAvailable: true };',
  './api.js': 'export const api = { shikiBatch: async ids => { globalThis.asked.push(ids); return {}; } };',
  '../shared/site.js': 'export const isHidden = () => false;',
};
const source = read('cards.js').replace(/ from "((?:\.|\.\.\/shared)\/[a-z]+\.js)";/g, (line, path) => {
  assert.ok(path in IMPORTS, `cards.js imports ${path}: no stand-in here`);
  return ` from "${asUrl(IMPORTS[path])}";`;
});
const cards = import(asUrl(source));

// Плитка: data-mal и обработчики; новая (makeCard) — из разметки строкой
const tile = mal => ({ dataset: { mal: String(mal) }, events: [], addEventListener(name) { this.events.push(name); },
  querySelector: () => null });
globalThis.document = {
  createElement: () => ({
    set innerHTML(html) { this.firstElementChild = tile(/data-mal="(\d+)"/.exec(html)[1]); },
  }),
};
// Сетка: плитки, атрибуты и isConnected; querySelectorAll отдаёт плитки
const grid = (tiles = [], attrs = []) => ({
  tiles, attrs: new Set(attrs), isConnected: true,
  hasAttribute(name) { return this.attrs.has(name); }, setAttribute(name) { this.attrs.add(name); },
  removeAttribute(name) { this.attrs.delete(name); }, querySelectorAll() { return this.tiles; },
  replaceChildren(...tiles) { this.tiles = tiles; },
});
const mals = el => el.tiles.map(t => Number(t.dataset.mal));

test('a new grid takes the server tiles instead of skeletons, and nothing without them', async () => {
  const { adoptTiles } = await cards;
  const tiles = [tile(1), tile(2)];
  const el = grid();
  assert.equal(adoptTiles(el, tiles), true);
  assert.deepEqual([mals(el), el.hasAttribute('data-ssr-tiles')], [[1, 2], true]);
  const empty = grid([tile(9)]);
  assert.equal(adoptTiles(empty, []), false);
  assert.deepEqual([mals(empty), empty.hasAttribute('data-ssr-tiles')], [[9], false]);
});

test('the first drawing over server tiles keeps them, warms them and asks Shikimori for all at once', async () => {
  const { placeCards } = await cards;
  globalThis.asked = [];
  const same = [tile(1), tile(2)];
  const el = grid([...same], ['data-ssr-tiles']);
  placeCards(el, [{ mal_id: 1 }, { mal_id: 2 }]);
  assert.deepEqual([el.tiles, el.hasAttribute('data-ssr-tiles')], [same, false]);
  assert.deepEqual(same.map(t => t.events), [['mouseenter', 'touchstart'], ['mouseenter', 'touchstart']]);
  const other = grid([tile(1), tile(2)], ['data-ssr-tiles']);
  const kept = other.tiles[0];
  placeCards(other, [{ mal_id: 1, title: 'One' }, { mal_id: 3, title: 'Three' }]);
  assert.deepEqual([mals(other), other.tiles[0] === kept, other.hasAttribute('data-ssr-tiles')], [[1, 3], true, false]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(globalThis.asked, [[1, 2], [1, 3]]);
});
