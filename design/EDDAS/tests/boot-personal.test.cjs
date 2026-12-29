/*
 * Первый вход страницы у вошедшего (js/app.js boot, js/account/auth.js refresh, js/app/router.js): пока идут шесть
 * /account/*, сетка уже на экране, а тайтл ждёт их; ушли с тайтла, пока он ждал, — он не рисуется; живое соединение —
 * после шести; упавший запрос тайтл не держит; выход, пока шесть шли, — их ответы не пишутся.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const JS = join(__dirname, '..', 'js');
const ORIGIN = 'https://asoplay.test/design/EDDAS/js/';

/** Модуль как скрипт контекста: без строк import и слова export; import.meta.url — его адрес, import("…") —
 *  __import (его не зовут: lazy — заглушка) */
function script(rel) {
  return readFileSync(join(JS, rel), 'utf8').replace(/^import [^;]+;\n/gm, '').replace(/^export /gm, '')
    .replace(/import\.meta\.url/g, JSON.stringify(`${ORIGIN}${rel}`))
    .replace(/\bimport\((["'][^"']+["'])\)/g, '__import($1)');
}

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };
const json = value => JSON.stringify(value);

/** Запуск страницы path вошедшим. Настоящие route.js, personal.js, auth.js, session.js, router.js и app.js, остальное
 *  — заглушки. /auth/* отвечают сразу, а каждый из шести /account/* ждёт answer(): по умолчанию пусто, Error — отказ.
 *  views — показанные страницы, starts() — запуски живого соединения */
function boot(path) {
  const views = [], six = {}, noop = () => {};
  let starts = 0;
  const location = { pathname: path, search: '', hash: '' };
  const move = (state, title, url) => { location.pathname = url; };
  const fetchJson = url => {
    const u = String(url);
    if (u.endsWith('/auth/config')) return Promise.resolve({});
    if (u.endsWith('/auth/me')) return Promise.resolve({ authenticated: true, user: { id: 7 } });
    return new Promise((resolve, reject) => { six[u.replace(/^.*\/account\//, '')] = { resolve, reject }; });
  };
  const page = name => (...args) => { views.push(args.length ? `${name} ${args[0]}` : name); };
  const outlet = {};  // #outlet — единственный элемент страницы: роутер кладёт в него «Загружаем…»
  const context = vm.createContext({
    console, URL, URLSearchParams, setTimeout: noop, clearTimeout: noop, setInterval: noop, clearInterval: noop,
    location, history: { pushState: move, replaceState: move }, localStorage: { getItem: () => null, setItem: noop },
    document: { baseURI: ORIGIN, documentElement: { classList: { toggle: noop } }, addEventListener: noop,
      querySelector: () => null },
    window: { self: 1, top: 1, innerWidth: 1280, innerHeight: 800, addEventListener: noop, scrollTo: noop },
    __import: () => new Promise(noop),
    // account/context.js, watch-entry.js, ui.js, as-hint.js, title-friends.js, header.js; shared/lazy.js, realtime.js
    ctx: {}, PRIVACY_DEFAULTS: {}, _fetchJson: fetchJson, authConfig: { social: {} }, _socialLogin: () => false,
    socialSiteUrl: () => '', socialSiteName: () => '', esc: s => s, mergeAuthConfig: noop,
    setContext: hooks => Object.assign(context.ctx, hooks), watchMap: () => ({}), _openDialog: noop,
    maybeOfferAsAccount: noop, resetAsHint: noop, _dropTitleFriends: noop, _signingOut: false, renderHeader: noop,
    lazy: () => Promise.resolve(null),
    realtime: { start: () => { starts += 1; }, restart: noop, refreshWatching: noop },
    // app/*.js, shared/images.js, shared/site.js, player/player.js
    setupNavigation: () => noop, $: sel => (sel === '#outlet' ? outlet : null), errorPage: () => '',
    loadingBlock: () => '', heroTimer: 0, state: {},
    viewHome: page('home'), viewCatalog: page('catalog'), viewRandom: page('random'), viewGenre: page('genre'),
    viewAnime: page('anime'), images: { configure: noop, install: noop }, BACKEND: '', imgUrl: s => s,
    SITE_PATH: /^\/(about|rules|privacy|copyright)$/, viewSitePage: page('site'),
    site: { apply: noop, isHidden: () => false, isAdult: () => false }, makeCard: noop, enrichWithShiki: noop,
    api: { pingBackend: async () => ({ ok: true, sources: [], cooling: [] }) }, setActiveNav: noop, Player: class {},
  });
  const run = rel => vm.runInContext(script(rel), context, { filename: rel });
  ['app/route.js', 'account/personal.js', 'account/auth.js', 'account/session.js'].forEach(run);
  // import * as account (js/account.js) — то, что берут роутер и app.js; personalReady и personalPending живые
  vm.runInContext(`globalThis.account = { setup, firstRequests, closeGate() {}, viewLogin() {},
    get personalReady() { return personalReady; }, get personalPending() { return personalPending; } };`, context);
  run('app/router.js');
  run('app.js');
  const answer = async (data = {}) => {
    for (const [name, gate] of Object.entries(six)) {
      if (data[name] instanceof Error) gate.reject(data[name]);
      else gate.resolve(data[name] ?? (name === 'lists' || name === 'history' ? [] : {}));
    }
    await settle();
  };
  return { context, views, six, answer, starts: () => starts };
}

test('signed in, home: the grid shows while the six are on the way; the live link starts after them', async () => {
  const b = boot('/');
  await settle();
  assert.deepEqual([b.views, Object.keys(b.six).sort(), b.starts()],
    [['home'], ['dub-prefs', 'history', 'lists', 'privacy', 'ratings', 'settings'], 0]);
  await b.answer();
  assert.deepEqual([b.views, b.starts()], [['home'], 1]);
});

test('signed in, a title waits for the six and shows after them', async () => {
  const b = boot('/anime/5');
  await settle();
  assert.deepEqual([b.views, b.context.account.personalPending], [[], true]);
  await b.answer();
  assert.deepEqual([b.views, b.context.account.personalPending, b.starts()], [['anime 5'], false, 1]);
});

test('leaving the title while the six are on the way: the grid shows at once, the title never', async () => {
  const b = boot('/anime/5');
  await settle();
  b.context.nav('/top');
  assert.deepEqual(b.views, ['catalog top']);
  await b.answer();
  assert.deepEqual([b.views, b.starts()], [['catalog top'], 1]);
});

test('one of the six failed: the title still shows, personalReady is fulfilled, ratings fall back', async () => {
  const b = boot('/anime/5');
  await settle();
  await b.answer({ ratings: new Error('down') });
  assert.deepEqual(b.views, ['anime 5']);
  assert.equal(await b.context.account.personalReady, undefined);
  assert.deepEqual([json(b.context.ctx.state.ratings), b.context.account.personalPending], ['{}', false]);
});

test('logout while the six are on the way: their answers are not written', async () => {
  const b = boot('/');
  await settle();
  // Как logout (js/account/header.js): вошедшего нет, личное — как у гостя
  vm.runInContext('ctx.state.user = null; _resetPersonal();', b.context);
  await b.answer({ lists: [{ mal_id: 1, status: 'watching' }], ratings: { 1: 9 } });
  const s = b.context.ctx.state;
  assert.deepEqual([json(s.lists), json(s.ratings), json(s.watch)], ['{}', '{}', '{}']);
});
