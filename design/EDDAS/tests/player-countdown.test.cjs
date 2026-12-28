/*
 * Отсчёт до премьеры в плеере (js/player/gates.js renderComingSoon): «только дата» считает дни вверх, со временем —
 * целые дни и часы; подпись клетки — по её числу (1 день, 2 дня, 5 дней, 11 дней, 21 день; так же часы, минуты и
 * секунды); дошёл до нуля — снова слой статуса и поиск серий.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { playerModules } = require('./player-harness.cjs');
const playerSource = playerModules();

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
// Склонение — настоящее, из js/account/ui.js: gates.js берёт _plural import'ом, а песочница плеера import снимает
const UI = readFileSync(join(__dirname, '..', 'js', 'account', 'ui.js'), 'utf8');
const PLURAL = /^export (function _plural\(n, forms\) \{\n[\s\S]*?\n\})/m.exec(UI)[1];

// Окно «Скоро» для premiere: разметка слоя, клетки отсчёта (число и подпись по ключу), вызов init, таймеры
function screen(premiere) {
  const cells = {};
  const overlay = { innerHTML: '', classList: { remove() {} } };
  // Клетка — только та, что есть в разметке слоя, как у querySelector в браузере
  const node = sel => {
    const [attr, what, k] = /data-([kl])="(\w)"/.exec(sel);
    if (!overlay.innerHTML.includes(attr)) return null;
    return ((cells[k] ??= {})[what === 'k' ? 'num' : 'label'] ??= { textContent: '' });
  };
  const nodes = { '#avPlayerOverlay': overlay, '#avEpisodesList': { innerHTML: '' },
                  '#avCountdown': { querySelector: node } };
  const intervals = [];
  const context = vm.createContext({
    console: { warn() {} }, Set, Map, esc: s => s, uniq: list => [...new Set(list)],
    document: { addEventListener() {}, removeEventListener() {} },  // плеер слушает av:status (status-watch.js)
    state: { backendAvailable: true, backendSources: ['oldyummy'] },
    site: { isHidden: () => false, isAdult: () => false, sourceOrder: () => [] },
    NON_ANIME_TYPES: new Set(['Music', 'CM', 'PV']),
    ruEpisodeTitle: (name, num) => name || `Episode ${num}`,
    errorPage: ({ title, message }) => `<empty>${title}|${message || ''}</empty>`,
    $: selector => nodes[selector] || null, $$: () => [],
    setTimeout: (fn) => { fn(); return 0; }, clearInterval() {},
    setInterval: (fn, ms) => { intervals.push(ms); return 1; },
  });
  vm.runInContext(`${PLURAL}\n${playerSource}\nglobalThis.Player = Player;`, context);
  const p = Object.create(context.Player.prototype);
  let inited = false;
  Object.assign(p, { init: () => { inited = true; }, status() {}, _bindReport() {} });
  p.renderComingSoon(premiere);
  const shown = k => cells[k] && `${cells[k].num?.textContent} ${cells[k].label?.textContent}`;
  return { overlay: nodes['#avPlayerOverlay'], shown, intervals, inited: () => inited };
}

test('the date-only countdown rounds the days up, the timed one shows whole days and the clock', () => {
  const left = Date.now() + 1.5 * DAY;
  const dateOnly = screen({ kind: 'ahead', at: new Date(left), timed: false });
  assert.equal(dateOnly.shown('d'), '2 дня');
  assert.equal(dateOnly.shown('h'), undefined);
  const timed = screen({ kind: 'ahead', at: new Date(left), timed: true });
  assert.equal(timed.shown('d'), '1 день');
  assert.match(timed.shown('h'), /^\d{2} час/);
  assert.equal(timed.intervals.length, 1);
});

test('every cell is labelled by its own number: 1, 2, 5, 11 and 21', () => {
  const words = {
    1: ['1 день', '01 час', '01 минута', '01 секунда'],
    2: ['2 дня', '02 часа', '02 минуты', '02 секунды'],
    5: ['5 дней', '05 часов', '05 минут', '05 секунд'],
    11: ['11 дней', '11 часов', '11 минут', '11 секунд'],
    21: ['21 день', '21 час', '21 минута', '21 секунда'],
  };
  for (const [n, expected] of Object.entries(words).map(([n, w]) => [Number(n), w])) {
    const at = new Date(Date.now() + n * (DAY + HOUR + MIN + SEC) + SEC / 2);  // полсекунды — запас на ход часов
    const s = screen({ kind: 'ahead', at, timed: true });
    assert.deepEqual(['d', 'h', 'm', 's'].map(s.shown), expected, `n = ${n}`);
    // «Только дата»: дни вверх — за n − ½ дня до начала дня премьеры осталось n дней
    const days = screen({ kind: 'ahead', at: new Date(Date.now() + (n - 0.5) * DAY), timed: false });
    assert.equal(days.shown('d'), expected[0], `date only, n = ${n}`);
  }
});

test('the markup before the first tick already labels the cells, and the date-only timer has one cell', () => {
  const timed = screen({ kind: 'ahead', at: new Date(Date.now() + 3 * DAY), timed: true });
  assert.equal((timed.overlay.innerHTML.match(/data-l=/g) || []).length, 4);
  const dateOnly = screen({ kind: 'ahead', at: new Date(Date.now() + 3 * DAY), timed: false });
  assert.equal((dateOnly.overlay.innerHTML.match(/data-l="d">дней</g) || []).length, 1);
});

test('a countdown that reaches zero brings the status back and starts the search, not «анонсировано»', () => {
  const s = screen({ kind: 'ahead', at: new Date(Date.now() - 1000), timed: true });
  assert.equal(s.inited(), true);
  assert.match(s.overlay.innerHTML, /id="avPlayerStatus"/);
  assert.doesNotMatch(s.overlay.innerHTML, /coming-soon/);
});
