/*
 * Переход по пути приложения (js/app/route.js, nav): обычный — новая запись истории, переход сайта (replace) —
 * замена записи, тот же адрес — роутер без записи; старый «#/…» и путь без «/» приводятся к пути.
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

// route.js в песочнице с адресом и историей браузера: каждая запись истории — в writes
function route(start = '/top') {
  const writes = [];
  const location = { pathname: start, search: '' };
  const move = kind => (state, title, url) => {
    writes.push(`${kind} ${url}`);
    const [p, q] = url.split('?');
    Object.assign(location, { pathname: p, search: q ? `?${q}` : '' });
  };
  const context = vm.createContext({ location, history: { pushState: move('push'), replaceState: move('replace') } });
  const code = readFileSync(join(__dirname, '..', 'js', 'app', 'route.js'), 'utf8').replace(/^export /gm, '');
  vm.runInContext(`${code}\nglobalThis.__m = { nav, setRouter };`, context);
  const routed = [];
  context.__m.setRouter(() => routed.push(location.pathname + location.search));
  return { nav: context.__m.nav, writes, routed };
}

test('a step of the person adds a history entry and routes', () => {
  const r = route();
  r.nav('/catalog?q=1');
  assert.deepEqual(r.writes, ['push /catalog?q=1']);
  assert.deepEqual(r.routed, ['/catalog?q=1']);
});

test('a step of the site replaces the entry, so back does not land where the site would move on again', () => {
  const r = route('/favorites');
  r.nav('/my/favorites', { replace: true });
  assert.deepEqual(r.writes, ['replace /my/favorites']);
  assert.deepEqual(r.routed, ['/my/favorites']);
});

test('the same address routes again with no entry, and old hash or bare paths become paths', () => {
  const r = route('/top');
  r.nav('/top');
  r.nav('#/season');
  r.nav('movies', { replace: true });
  r.nav(42);
  assert.deepEqual(r.writes, ['push /season', 'replace /movies']);
  assert.deepEqual(r.routed, ['/top', '/season', '/movies']);
});
