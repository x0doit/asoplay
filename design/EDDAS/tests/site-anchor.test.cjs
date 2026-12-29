/*
 * Якоря «#…» (js/app/anchor.js, onHistory и nav в js/app/route.js): нажатие на ссылку раздела — новая запись истории
 * (тот же «#…» — без неё) и окно к разделу под шапкой с отступом; неизвестный id и старый «#/путь» — не якорь;
 * фокус — только цели с tabindex; «Назад» и «вперёд» только по «#…» роутер не зовут, по пути — зовут; со страницы
 * с «#…» ссылка на неё же без «#…» — новая запись, а не роутер на месте.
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

const source = name => readFileSync(join(__dirname, '..', 'js', 'app', name), 'utf8').replace(/^export /gm, '');
// Объекты из песочницы — с её прототипами: сравниваем их копии
const plain = value => JSON.parse(JSON.stringify(value));

// anchor.js в песочнице: окно прокручено на scrollY, низ шапки — headerBottom, элементы страницы — по id
function anchor({ hash = '', scrollY = 500, headerBottom = 64, ids = {} } = {}) {
  const writes = [], scrolls = [], focused = [];
  const location = { hash };
  const document = {
    getElementById: id => ids[id] || null,
    querySelector: sel => (sel === '.app-header' ? { getBoundingClientRect: () => ({ bottom: headerBottom }) } : null),
  };
  const window = { scrollY, scrollTo: options => scrolls.push(options) };
  const history = { pushState: (state, title, url) => { writes.push(url); location.hash = url; } };
  const context = vm.createContext({ location, document, window, history });
  vm.runInContext(`${source('anchor.js')}\nglobalThis.__m = { anchorTarget, toAnchor, anchorClick };`, context);
  return { ...context.__m, writes, scrolls, focused, location };
}

// Элемент страницы: верх на top px от верха окна; focusable — с tabindex
function element(top, focusable = false, focused = []) {
  return {
    getBoundingClientRect: () => ({ top }),
    hasAttribute: name => name === 'tabindex' && focusable,
    focus: options => focused.push(options),
  };
}

// Нажатие: preventDefault отмечается в prevented
function click() {
  const e = { prevented: false, preventDefault() { this.prevented = true; } };
  return e;
}

test('a click on a section link adds one entry and puts the heading under the header with a gap', () => {
  const a = anchor({ ids: { stored: element(300) } });
  const first = click();
  a.anchorClick(first, '#stored');
  assert.equal(first.prevented, true);
  assert.deepEqual(a.writes, ['#stored']);
  assert.deepEqual(plain(a.scrolls), [{ top: 300 + 500 - 64 - 16, behavior: 'instant' }]);
  a.anchorClick(click(), '#stored');                  // тот же раздел ещё раз: окно к нему, записи нет
  assert.deepEqual(a.writes, ['#stored']);
  assert.equal(a.scrolls.length, 2);
});

test('an unknown id and an old "#/path" stay with the browser', () => {
  const a = anchor({ ids: { stored: element(300) } });
  for (const href of ['#nothing', '#/catalog', '#']) {
    const e = click();
    a.anchorClick(e, href);
    assert.equal(e.prevented, false, href);
  }
  assert.deepEqual([a.writes, a.scrolls], [[], []]);
  assert.equal(a.toAnchor('#nothing'), false);
});

test('only a target with tabindex takes the focus, and without scrolling', () => {
  const focused = [];
  const a = anchor({ ids: { 'main-content': element(80, true, focused), team: element(900, false, focused) } });
  a.anchorClick(click(), '#team');
  assert.deepEqual(focused, []);
  a.anchorClick(click(), '#main-content');
  assert.deepEqual(plain(focused), [{ preventScroll: true }]);
});

test('the address hash leads to its section after drawing, percent-encoding opened, broken one kept, top never negative', () => {
  const a = anchor({ hash: '#%D0%B2%D1%85%D0%BE%D0%B4', scrollY: 0, ids: { 'вход': element(40), '%E0%A4%A': element(700) } });
  assert.equal(a.toAnchor(), true);
  assert.deepEqual(plain(a.scrolls), [{ top: 0, behavior: 'instant' }]);
  assert.equal(a.toAnchor('#%E0%A4%A'), true);
  assert.deepEqual(plain(a.scrolls[1]), { top: 700 - 64 - 16, behavior: 'instant' });
});

// route.js в песочнице: адрес с «#…», роутер пишет, что рисовал
function route(start) {
  const [path, hash = ''] = start.split('#');
  const location = { pathname: path, search: '', hash: hash ? `#${hash}` : '' };
  const writes = [];
  const push = (state, title, url) => {
    writes.push(url);
    const [p, h = ''] = url.split('#');
    Object.assign(location, { pathname: p, search: '', hash: h ? `#${h}` : '' });
  };
  const context = vm.createContext({ location, history: { pushState: push, replaceState: push } });
  vm.runInContext(`${source('route.js')}\nglobalThis.__m = { nav, setRouter, nextRoute, onHistory };`, context);
  const routed = [];
  context.__m.setRouter(() => { context.__m.nextRoute(); routed.push(location.pathname + location.hash); });
  return { ...context.__m, location, writes, routed };
}

test('back or forward that changes only the hash does not redraw the page; a new path does', () => {
  const r = route('/privacy');
  r.nav('/privacy');                                  // первый рисунок страницы
  r.location.hash = '#cookies';                        // «Назад» к разделу этой же страницы
  r.onHistory();
  r.location.hash = '';
  r.onHistory();
  assert.deepEqual(r.routed, ['/privacy']);
  Object.assign(r.location, { pathname: '/rules', hash: '#lists' });
  r.onHistory();
  assert.deepEqual(r.routed, ['/privacy', '/rules#lists']);
});

test('from a section of a page, the link to the same page without the hash adds an entry', () => {
  const r = route('/about#team');
  r.nav('/about');
  assert.deepEqual(r.writes, ['/about']);
  assert.deepEqual(r.routed, ['/about']);
});
