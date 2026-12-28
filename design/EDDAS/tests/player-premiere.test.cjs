/*
 * Премьера в плеере (js/player/titles.js _premiere, player.js init, gates.js renderComingSoon): дата и время эфира по
 * Токио, «только дата», дата без дня, прошедшая дата при старом статусе; поиск за «Скоро» закрыт, в том числе для
 * поздних названий; после премьеры — «Ищем серии…» и «Премьера была …». Сам отсчёт — player-countdown.test.cjs.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const { playerModules } = require('./player-harness.cjs');
const playerSource = playerModules();

const DAY = 86400000;
const iso = ms => new Date(ms).toISOString().slice(0, 10) + 'T00:00:00+00:00';
const ymd = ms => { const d = new Date(ms); return { day: d.getUTCDate(), month: d.getUTCMonth() + 1, year: d.getUTCFullYear() }; };
const WEEKDAY = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

// Анонс: дата start (мс, UTC-полночь) и broadcast; prop — как у Jikan (день есть), если не задано иначе
function anime(start, broadcast, { prop = ymd(start), status = 'Not yet aired' } = {}) {
  return { status, broadcast, aired: { from: start === null ? null : iso(start), prop: { from: prop } } };
}

function harness(a, nodes = {}) {
  const intervals = [];
  const context = vm.createContext({
    console: { warn() {} }, Set, Map, esc: s => s, uniq: list => [...new Set(list)],
    document: { addEventListener() {}, removeEventListener() {} },  // плеер слушает av:status (status-watch.js)
    realtime: { watchComments() {} },  // и подписывает страницу на её тайтл: кадр episodes (status-watch.js)
    state: { backendAvailable: true, backendSources: ['oldyummy'] },
    // players — виды плеера: init подписывается на них (js/player/kinds.js)
    site: { isHidden: () => false, isAdult: () => false, sourceOrder: () => [], players: () => ({}) },
    NON_ANIME_TYPES: new Set(['Music', 'CM', 'PV']),
    ruEpisodeTitle: (name, num) => name || `Episode ${num}`,
    errorPage: ({ title, message }) => `<empty>${title}|${message || ''}</empty>`,
    $: selector => nodes[selector] || null,
    $$: () => [],
    setTimeout: (fn) => { fn(); return 0; }, setInterval: (fn, ms) => { intervals.push(ms); return 1; }, clearInterval() {},
  });
  vm.runInContext(playerSource + '\nglobalThis.Player = Player;', context);
  const p = Object.create(context.Player.prototype);
  const calls = { discovered: 0, coming: [], statuses: [], unavailable: 0 };
  Object.assign(p, {
    anime: a, titles: ['Title'], sources: {}, episodes: [], currentEp: 0, _reqId: 1, _dubsCache: new Map(),
    status: m => calls.statuses.push(m), _bindReport() {}, renderUnavailable: () => { calls.unavailable += 1; },
    discoverWithFallback: async () => { calls.discovered += 1; },
    _adoptAnyReadySource: () => false, _renderFoundSource: () => false,
  });
  return { p, calls, intervals, context };
}

// Ближайший будущий день недели wd (0 — воскресенье) не раньше чем через days дней — UTC-полночь
function futureDay(wd, days = 10) {
  let ms = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) + days * DAY;
  while (new Date(ms).getUTCDay() !== wd) ms += DAY;
  return ms;
}

test('a released title has no premiere', () => {
  assert.equal(harness({ status: 'Currently Airing', aired: { from: iso(Date.now()) } }).p._premiere(), null);
});

test('a night slot counts to that calendar day at the Tokyo time', () => {
  const sunday = futureDay(0);
  const pr = harness(anime(sunday, 'Sundays at 01:30 (JST)')).p._premiere();
  assert.equal(pr.kind, 'ahead');
  assert.equal(pr.timed, true);
  assert.equal(pr.at.toISOString(), new Date(sunday - 9 * 3600000 + 90 * 60000).toISOString());  // 01:30 JST = 16:30 UTC накануне
});

test('the object form of broadcast is read by its string', () => {
  const friday = futureDay(5);
  const pr = harness(anime(friday, { day: 'Fridays', time: '23:30', timezone: 'Asia/Tokyo', string: 'Fridays at 23:30 (JST)' })).p._premiere();
  assert.equal(pr.timed, true);
  assert.equal(pr.at.toISOString(), new Date(friday + (23.5 - 9) * 3600000).toISOString());
});

test('no hour, an unknown slot or another weekday give the date only, from the start of the day in Tokyo', () => {
  const monday = futureDay(1);
  for (const b of ['Mondays at Unknown', 'Unknown', null, undefined, '', 'Thursdays at 23:56 (JST)', 'Mondays at 23:00 (PST)']) {
    const pr = harness(anime(monday, b)).p._premiere();
    assert.equal(pr.kind, 'ahead', String(b));
    assert.equal(pr.timed, false, String(b));
    assert.equal(pr.at.toISOString(), new Date(monday - 9 * 3600000).toISOString(), String(b));
  }
});

test('a month-only date, no date or a broken one count as no date at all', () => {
  const jan1 = futureDay(new Date(Date.UTC(2030, 0, 1)).getUTCDay(), 40);
  for (const a of [anime(jan1, 'Unknown', { prop: { day: null, month: null, year: null } }), anime(null, 'Unknown'),
                   { status: 'Not yet aired', aired: { from: 'soon' } }, { status: 'Not yet aired' }]) {
    assert.deepEqual({ ...harness(a).p._premiere() }, { kind: 'none' });
  }
});

test('a date that has passed while the status is still «not yet aired» is a premiere that happened', () => {
  const pr = harness(anime(Date.now() - 2 * DAY, 'Unknown')).p._premiere();
  assert.equal(pr.kind, 'passed');
});

test('ahead and no date show «Скоро» and keep every search shut, late titles included', async () => {
  for (const a of [anime(futureDay(0), 'Sundays at 01:30 (JST)'), anime(null, 'Unknown')]) {
    const { p, calls } = harness(a);
    p.renderComingSoon = pr => calls.coming.push(pr.kind);
    await p.init();
    await p.addTitles(['Late Russian title']);
    await p.rediscover();
    assert.deepEqual(calls.coming, [a.aired.from ? 'ahead' : 'none']);
    assert.equal(calls.discovered, 0);
    assert.equal(p._gated, true);
  }
});

test('after the premiere the page looks for episodes and says «Премьера была …» when there are none', async () => {
  const { p, calls } = harness(anime(Date.now() - DAY, 'Unknown'));
  p.renderComingSoon = pr => calls.coming.push(pr.kind);
  await p.init();
  assert.ok(calls.statuses.includes('Ищем серии…'), calls.statuses.join(' | '));
  assert.equal(calls.discovered, 2);
  assert.deepEqual(calls.coming, ['passed']);
  assert.equal(calls.unavailable, 0);
});

test('after the premiere a found source plays as usual', async () => {
  const { p, calls } = harness(anime(Date.now() - DAY, 'Unknown'));
  p.renderComingSoon = pr => calls.coming.push(pr.kind);
  p._renderFoundSource = () => true;
  await p.init();
  assert.equal(calls.discovered, 1);
  assert.deepEqual(calls.coming, []);
});

test('a source that knows the title but gives no episodes says only «Серий пока нет»', async () => {
  const { p, calls } = harness({ status: 'Currently Airing' });
  p.renderComingSoon = pr => calls.coming.push(pr.kind);
  p._matchedNoEps = true;
  await p.init();
  assert.deepEqual(calls.coming, ['noeps']);
});

function screen(premiere) {
  const nodes = { '#avPlayerOverlay': { innerHTML: '', classList: { remove() {} } }, '#avEpisodesList': { innerHTML: '' },
                  '#avCountdown': null };
  const h = harness({}, nodes);
  h.p.init = () => { h.calls.inited = true; };
  h.p.renderComingSoon(premiere);
  return { ...h, overlay: nodes['#avPlayerOverlay'], list: nodes['#avEpisodesList'] };
}

test('each premiere state has its own words on the player and in the episode list', () => {
  const at = new Date(futureDay(0) - 9 * 3600000 + 90 * 60000);
  const timed = screen({ kind: 'ahead', at, timed: true });
  assert.match(timed.overlay.innerHTML, /До выхода осталось/);
  assert.equal((timed.overlay.innerHTML.match(/data-k=/g) || []).length, 4);
  assert.match(timed.overlay.innerHTML, /\d{2}:\d{2}/);
  assert.match(timed.list.innerHTML, /Серий пока нет\|Аниме ещё не вышло\./);

  const dateOnly = screen({ kind: 'ahead', at: new Date(Date.UTC(2031, 0, 6) - 9 * 3600000), timed: false });
  assert.equal((dateOnly.overlay.innerHTML.match(/data-k=/g) || []).length, 1);
  assert.match(dateOnly.overlay.innerHTML, /6 января 2031/);
  assert.doesNotMatch(dateOnly.overlay.innerHTML, /\d{2}:\d{2}/);

  const passed = screen({ kind: 'passed', at: new Date(Date.UTC(2026, 0, 9) - 9 * 3600000), timed: false });
  assert.match(passed.overlay.innerHTML, /Премьера была 9 января 2026/);
  assert.match(passed.overlay.innerHTML, /Серий пока нет/);
  assert.match(passed.list.innerHTML, /Серий пока нет\|<\/empty>/);

  const noeps = screen({ kind: 'noeps' });
  assert.match(noeps.overlay.innerHTML, /Серий пока нет/);
  assert.doesNotMatch(noeps.overlay.innerHTML, /анонсировано|Премьера/);

  const none = screen({ kind: 'none' });
  assert.match(none.overlay.innerHTML, /Аниме анонсировано/);
  assert.match(none.overlay.innerHTML, /Дата премьеры пока не объявлена/);
  for (const s of [passed, noeps, none]) assert.equal(s.intervals.length, 0);
});
