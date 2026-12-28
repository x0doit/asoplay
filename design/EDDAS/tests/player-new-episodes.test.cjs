/*
 * Новая серия на открытой странице тайтла (js/player/status-watch.js, кадр episodes): страница подписана на свой
 * тайтл (с чатом — тайтл и серия, ушла — ни на что), перечитывает серии только на экране, через случайные 0–60 с и
 * только если этой серии в списке ещё нет: нарисованный список — свежие ключи источника вместе со счётчиком «N эп.» и
 * «Следующей», плашка «Серий пока нет» — поиск с начала, идущий поиск не трогается.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness } = require('./player-harness.cjs');

/** Страница «Фрирен» (52991): visible — на экране ли вкладка, rendered — нарисован ли список серий (серии 1 и 2,
 *  человек на второй), plate — класс плашки в слое статуса (нет — там спиннер поиска). Источник при перечитывании
 *  отдаёт уже три серии. Таймеры копятся, tick() их пускает. */
function page({ visible = true, rendered = true, plate = null } = {}) {
  const on = {}, watched = [], timers = [], log = { refreshed: 0, inits: 0 };
  const doc = { visibilityState: visible ? 'visible' : 'hidden',
    addEventListener: (type, fn) => { (on[type] ||= []).push(fn); },
    removeEventListener: (type, fn) => { on[type] = (on[type] || []).filter(f => f !== fn); },
    createElement: () => ({ classList: { toggle() {} } }) };  // «Неточно?» (js/player/skip-fix.js)
  const overlay = { innerHTML: '', querySelector: sel => (plate && sel.includes(plate) ? {} : null) };
  const nodes = { '#avPlayerOverlay': overlay, '#avEpCount': { textContent: '2 эп.' }, '#avPrevEp': { disabled: false },
    '#avNextEp': { disabled: true } };
  const p = harness({}, {
    // Ключи — копией: массив песочницы vm с массивом проверки по deepEqual не сравнить
    document: doc, realtime: { watchComments: objects => watched.push([...objects]) },
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout() {},
    $: sel => nodes[sel] || { classList: { toggle() {} }, querySelector: () => null, appendChild() {} },
  });
  Object.assign(p, { malId: 52991, _activeSource: 'oldyummy', _rendered: rendered, currentEp: 1,
    episodes: rendered ? [{ num: 1 }, { num: 2 }] : [],
    discoverBackend: async src => {
      log.refreshed += 1;
      p.sources[`backend:${src}`] = { episodes: [1, 2, 3].map(num => ({ num, key: `k${num}` })) };
      return true;
    },
    init: async () => { log.inits += 1; } });
  p._watchBackendStatus();
  const fire = (type, detail) => (on[type] || []).forEach(fn => fn({ detail }));
  const tick = async () => { for (const t of timers.splice(0)) t.fn(); await new Promise(r => setImmediate(r)); };
  return { p, doc, on, watched, timers, log, overlay, nodes, fire, tick };
}

test('the page watches its title, the chat adds its episode, a page that left watches nothing', () => {
  const w = page();
  w.p._watchObjects(['asoplay:episode:52991.2']);  // как чат серии (deps.watch)
  w.p.destroyed = true;
  w.p._unwatchBackendStatus();
  assert.deepEqual(w.watched, [['asoplay:anime:52991'], ['asoplay:anime:52991', 'asoplay:episode:52991.2'], []]);
  assert.deepEqual(Object.values(w.on).flat(), []);
});

test('a new episode: a visible page re-reads its list once, within 0–60 s; known numbers and other titles do nothing',
  async () => {
    const w = page();
    w.fire('av:episodes', { mal_id: 52991, episode: 2 });  // уже в списке
    w.fire('av:episodes', { mal_id: 1, episode: 3 });      // чужой тайтл
    assert.equal(w.timers.length, 0);
    w.fire('av:episodes', { mal_id: 52991, episode: 3 });
    w.fire('av:episodes', { mal_id: 52991, episode: 3 });  // второй кадр — тот же таймер
    assert.equal(w.timers.length, 1);
    assert.ok(w.timers[0].ms >= 0 && w.timers[0].ms < 60_000);
    await w.tick();
    assert.deepEqual([w.log.refreshed, w.log.inits], [1, 0]);
    // Человек на последней серии: в списке третья — счётчик «3 эп.», «Следующая» включена
    assert.deepEqual([w.nodes['#avEpCount'].textContent, w.nodes['#avNextEp'].disabled], ['3 эп.', false]);
  });

test('a hidden page waits until it is shown', async () => {
  const w = page({ visible: false });
  w.fire('av:episodes', { mal_id: 52991, episode: 3 });
  w.fire('visibilitychange');
  assert.equal(w.timers.length, 0);
  w.doc.visibilityState = 'visible';
  w.fire('visibilitychange');
  await w.tick();
  assert.equal(w.log.refreshed, 1);
});

test('«Серий пока нет» starts the search again; a search still running is left alone', async () => {
  const plate = page({ rendered: false, plate: '.coming-soon' });
  plate.fire('av:episodes', { mal_id: 52991, episode: 1 });
  await plate.tick();
  assert.deepEqual([plate.log.inits, plate.log.refreshed], [1, 0]);
  assert.match(plate.overlay.innerHTML, /avPlayerStatus/);
  const busy = page({ rendered: false });
  busy.fire('av:episodes', { mal_id: 52991, episode: 1 });
  await busy.tick();
  assert.deepEqual([busy.log.inits, busy.log.refreshed], [0, 0]);
});
