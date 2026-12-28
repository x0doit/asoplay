/*
 * Сетка карточек и обогащение (js/app/cards.js renderGrid, enrichWithShiki): повторы по названиям Jikan сетка убирает
 * до отрисовки и только потом режет до limit, «виденные» — свои у каждой отрисовки; обогащение по Shikimori меняет
 * названия, но карточек не удаляет, даже когда русские названия у сезонов совпадают. Ключи повторов —
 * title-repeats.test.cjs.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..). Импорты cards.js подменяются: text.js —
 * настоящий, base.js, state.js, api.js и ../shared/site.js — заглушки ниже. Документа нет: плитка сетки хранит свою
 * разметку строкой.
 *   node --test design/EDDAS/tests/*.test.cjs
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
  './state.js': 'export const state = globalThis.gridState;',
  './api.js': 'export const api = { shikiBatch: ids => globalThis.shikiBatch(ids) };',
  '../shared/site.js': 'export const isHidden = () => false;',
};
const source = read('cards.js').replace(/ from "((?:\.|\.\.\/shared)\/[a-z]+\.js)";/g, (line, path) => {
  assert.ok(path in IMPORTS, `cards.js imports ${path}: no stand-in here`);
  return ` from "${asUrl(IMPORTS[path])}";`;
});
const load = () => import(asUrl(source));

// Без браузера: плитка — разметка строкой и data-mal из неё; сетка — список плиток
globalThis.gridState = { backendAvailable: false };
globalThis.document = {
  createElement: () => ({
    set innerHTML(html) {
      this.firstElementChild = { html, mal: Number(/data-mal="(\d+)"/.exec(html)[1]), addEventListener() {} };
    },
  }),
};
const grid = () => ({
  innerHTML: '', tiles: [], hasAttribute: () => false, removeAttribute() {}, querySelectorAll() { return this.tiles; },
  replaceChildren(...tiles) { this.tiles = tiles; },
});
const drawn = el => el.tiles.map(tile => tile.mal);

// Плитки уже нарисованной сетки для обогащения: data-mal, название, постер; remove() убирает плитку из сетки
function drawnGrid(entries) {
  const el = { tiles: [] };
  el.querySelectorAll = selector => { assert.equal(selector, '.av-card'); return el.tiles; };
  for (const [mal, title] of entries) {
    const tile = {
      dataset: { mal: String(mal) },
      name: { textContent: title, title },
      img: { alt: title, dataset: {}, getAttribute: () => 'poster.jpg' },
      querySelector: selector => ({ '.av-card-title': tile.name, '.av-card-img img': tile.img })[selector] ?? null,
      remove: () => { el.tiles = el.tiles.filter(t => t !== tile); },
    };
    el.tiles.push(tile);
  }
  return el;
}

// Ответ списка у нашего Jikan: только title, без title_english; продолжения идут за первым сезоном
const tv = (mal_id, title) => ({ mal_id, title, type: 'TV' });
const AOT = tv(16498, 'Shingeki no Kyojin');
const AOT2 = tv(25777, 'Shingeki no Kyojin Season 2');
const AOT3 = tv(35760, 'Shingeki no Kyojin Season 3');
const MHA = tv(31964, 'Boku no Hero Academia');
const MHA2 = tv(33486, 'Boku no Hero Academia 2nd Season');
const MHA3 = tv(36456, 'Boku no Hero Academia 3rd Season');
const FMA = tv(5114, 'Fullmetal Alchemist: Brotherhood');

test('one card for «Boku no Hero Academia» and «… 2nd Season»: the repeat goes before drawing', async () => {
  const { renderGrid } = await load();
  const el = grid();
  renderGrid(el, [MHA, MHA2, FMA], 24);
  assert.deepEqual(drawn(el), [31964, 5114]);
});

test('the limit counts drawn cards: repeats go first, then the slice', async () => {
  const { renderGrid } = await load();
  const el = grid();
  renderGrid(el, [AOT, AOT2, MHA, MHA2, MHA3, FMA, AOT3], 3);
  assert.deepEqual(drawn(el), [16498, 31964, 5114]);
});

test('every grid has its own seen set: the second grid keeps what the first one drew', async () => {
  const { renderGrid } = await load();
  const first = grid();
  const second = grid();
  renderGrid(first, [AOT, MHA], 24);
  renderGrid(second, [AOT2, FMA, MHA2], 24);
  assert.deepEqual(drawn(first), [16498, 31964]);
  assert.deepEqual(drawn(second), [25777, 5114, 33486]);
});

test('Shikimori names change titles only: two seasons with the same Russian name both stay', async () => {
  const { enrichWithShiki } = await load();
  gridState.backendAvailable = true;
  try {
    // Одно и то же название и названия, равные после normTitle («… 2» и «… 3»): прежний проход удалял вторую плитку
    for (const [ru2, ru3] of [['Атака титанов', 'Атака титанов'], ['Атака титанов 2', 'Атака титанов 3']]) {
      const asked = [];
      globalThis.shikiBatch = async ids => {
        asked.push(ids);
        return { 25777: { russian: ru2 }, 35760: { russian: ru3 } };
      };
      const el = drawnGrid([[25777, 'Shingeki no Kyojin Season 2'], [35760, 'Shingeki no Kyojin Season 3']]);
      await enrichWithShiki(el, [AOT2, AOT3]);
      assert.deepEqual(asked, [[25777, 35760]]);
      assert.deepEqual(el.tiles.map(tile => [tile.dataset.mal, tile.name.textContent, tile.img.alt]),
        [['25777', ru2, ru2], ['35760', ru3, ru3]]);
    }
  } finally {
    gridState.backendAvailable = false;
  }
});
