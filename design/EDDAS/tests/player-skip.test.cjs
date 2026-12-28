/*
 * Кнопки поверх видео (js/player/skip.js, жалобы №6 и #25): «Пропустить опенинг» — только по точному времени
 * опенинга (свой опенинг Kodik показывает сам): без разметки другой озвучки наша скрыта у всех на любой позиции, с ней
 * (#25 (ii)) — с a + 1 до b − 1, пока не видна кнопка Kodik, и нажатие перематывает на b − 1;
 * «Следующая серия» — серия отмечается досмотренной уже за 2,5 минуты до конца и следующая начинается сама, у Kodik
 * — и с длиной серии из первых 5 с, и сразу по перемотке на паузе (тогда он шлёт только её), а со своей разметкой
 * эндинга (js/player/kodik-marks.js) — с начала эндинга, и у Kodik в нашем кадре без своего опенинга — тоже, после
 * ответа чужой разметки; вне своих минут, на последней серии и без позиции кнопок нет.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness, last, skipsDouble, viaLink } = require('./player-harness.cjs');

const DURATION = 1420;
const settle = () => new Promise(resolve => setImmediate(resolve));

// Плеер на 1-й серии из трёх, открытой полминуты назад, кадр — подставка (как в player-next-play.test.cjs). Кнопки —
// подставка AsoPlayer.skips (skipsDouble) в узлах с hidden, onclick и классами; сначала они видны, чтобы пропущенная
// сверка не сошла за скрытие. saved — записи точки просмотра, at(t) — длина серии и позиция от кадра
function opened({ kodik = false, api = {} } = {}) {
  const listeners = [], posted = [], saved = [], nodes = new Map();
  const $ = selector => {
    if (!nodes.has(selector)) {
      const classes = new Set();
      nodes.set(selector, { hidden: false, onclick: null, classes, querySelector: inner => $(inner), appendChild() {},
        style: { setProperty() {} },
        classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) } });
    }
    return nodes.get(selector);
  };
  const frame = { postMessage: data => posted.push(data) };
  const iframe = { contentWindow: frame, src: 'http://127.0.0.1:8787/player/frame?url=ep1', addEventListener() {} };
  const p = harness(api, {
    $, librarySkips: skipsDouble, state: { autoNext: true, user: null, backendSources: [] },
    window: { addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } },
    realtime: { refreshWatching() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},  // часы тишины Kodik
    saveProgress: (...args) => saved.push(args), getProgress: () => null, getWatch: () => null, ensureWatchEntry() {},
    parseEpDurationMin: () => 24,
  });
  last().Player.prototype._setupAutoNext.call(p);
  Object.assign(p, {
    episodes: [{ num: 1 }, { num: 2 }, { num: 3 }], currentEp: 0, anime: { episodes: 3, images: {} },
    _iframeEl: iframe, _playStartedAt: Date.now() - 30_000, _frameIsKodik: kodik, _seekKind: kodik ? 'kodik' : null,
    playEpisode(i) {
      this._reqId += 1;
      this.currentEp = i;
      this._lastTime = 0;
      iframe.src = `http://127.0.0.1:8787/player/frame?url=ep${i + 1}`;
      this._seekKind = kodik ? 'kodik' : null;
      return Promise.resolve();
    },
  });
  const send = data => {  // из окна кадра — через связь с кадром библиотеки (viaLink)
    viaLink(p, iframe);
    listeners.forEach(fn => fn({ source: frame, origin: 'null', data }));
  };
  const at = t => {
    send({ key: 'kodik_player_duration_update', value: DURATION });
    send({ key: 'kodik_player_time_update', value: t });
  };
  return { p, send, posted, saved, at, layer: $('#avSkips'), op: $('.ap-skip-part'), next: $('.ap-skip-next') };
}

const ready = send => send({ type: 'asoplay:frame-ready', seek: true });
const seeks = posted => posted.filter(m => m?.type === 'asoplay:seek').map(m => m.time);
const plays = posted => posted.filter(m => m?.type === 'asoplay:play');

test('«Пропустить опенинг» without foreign marks stays hidden on our frame and on Kodik, and nothing seeks', () => {
  const our = opened(), kodik = opened({ kodik: true });
  ready(our.send);
  const seen = [];
  for (const t of [1, 30, 100, 300, 400, DURATION - 200, DURATION - 60]) {
    our.at(t);
    kodik.at(t);
    seen.push([our.op.hidden, kodik.op.hidden]);
  }
  assert.deepEqual([seen, seeks(our.posted), seeks(kodik.posted)], [Array(7).fill([true, true]), [], []]);
});

test('«Следующая серия»: the episode is watched 2.5 minutes before its end, and the next one starts', async () => {
  const { p, send, posted, saved, at, next } = opened();
  ready(send);
  at(DURATION - 140);  // раньше 92 % и последних 90 с: без кнопки серия ещё не досмотрена
  assert.equal(next.hidden, false);
  next.onclick();
  assert.deepEqual([p.currentEp, saved.at(-1)], [1, [38000, 1, DURATION, DURATION]]);
  await settle();
  ready(send);
  assert.equal(plays(posted).length, 1, 'the next episode plays from its frame-ready');
  // Kodik шлёт длину один раз, часто в первые 5 с после пуска серии, когда сигналы ещё не считаются
  const kodik = opened({ kodik: true });
  kodik.p._playStartedAt = Date.now();
  kodik.send({ key: 'kodik_player_duration_update', value: DURATION });
  kodik.p._playStartedAt = Date.now() - 30_000;
  kodik.send({ key: 'kodik_player_time_update', value: DURATION - 100 });
  assert.deepEqual([kodik.next.hidden, kodik.layer.classes.has('is-placed')], [false, true]);  // над кнопками Kodik
});

test('Kodik on pause: a manual seek alone shows and hides «Следующая серия» at once, and its click works', () => {
  const { p, send, next } = opened({ kodik: true });
  send({ key: 'kodik_player_duration_update', value: DURATION });
  send({ key: 'kodik_player_time_update', value: 300 });
  const seen = [next.hidden];
  send({ key: 'kodik_player_seek', value: { time: DURATION - 100.4 } });  // на паузе Kodik шлёт только её
  seen.push(next.hidden);
  send({ key: 'kodik_player_seek', value: { time: 600 } });
  seen.push(next.hidden);
  send({ key: 'kodik_player_seek', value: { time: DURATION - 90 } });
  next.onclick();
  assert.deepEqual([seen, p.currentEp], [[true, false, true], 1]);
});

test('no buttons without a position, outside their minutes, on the last episode or in other frames', () => {
  const { p, send, at, op, next } = opened();
  ready(send);
  const seen = [];
  const look = () => seen.push([op.hidden, next.hidden]);
  p._syncEpisodeNav();  // позиции ещё нет
  look();
  at(400);  // после 6 минут
  look();
  at(DURATION - 160);  // за 10 с до последних 2,5 минут
  look();
  p.currentEp = 2;
  at(DURATION - 60);  // последняя серия
  look();
  const other = opened();
  other.at(DURATION - 60);
  seen.push([other.op.hidden, other.next.hidden]);
  assert.deepEqual(seen, Array(5).fill([true, true]));
});

// Своя разметка кадра Kodik (мост, player/bridge/06-marks.js): эндинг 20:00–23:30 при длине 23:40 — раньше окна (А)
const MARKS = { type: 'asoplay:skips', own: true, opening: [42, 134], ending: [1200, 1410] };
const marks = p => ({ ...MARKS, doc: p._frameSrc() });

test('own Kodik ending: «Следующая серия» from its start on, not before, and no «Пропустить опенинг»', () => {
  const { p, send, saved, at, op, next } = opened({ kodik: true });
  at(1210);
  const seen = [next.hidden];  // разметки ещё нет: до окна (А)
  p._playStartedAt = Date.now();  // разметка приходит и в первые 5 с, кнопки сверяются сразу
  send(marks(p));
  seen.push(next.hidden);
  p._playStartedAt = Date.now() - 30_000;
  for (const t of [60, 1199, 1200]) { at(t); seen.push([op.hidden, next.hidden]); }
  assert.deepEqual(seen, [true, false, [true, true], [true, true], [true, false]]);
  next.onclick();  // за 220 с до конца — серия всё равно досмотрена
  assert.deepEqual([p.currentEp, saved.at(-1)], [1, [38000, 1, DURATION, DURATION]]);
});

// Чужая разметка (#25 (ii), js/player/kodik-marks.js): у кадра Kodik своего опенинга нет, сервер отдаёт опенинг
// другой озвучки той же серии [42, 134]; запрос — после своей разметки кадра, один на кадр
test('foreign opening: ours from a + 1 to b − 1, hidden while Kodik shows his, the click seeks to b − 1', async () => {
  const asked = [];
  const found = { state: 'ok', opening: [42, 134], ending: null };
  const api = { kodikMarks: async (...args) => { asked.push(args); return found; } };
  const { p, send, posted, at, op } = opened({ kodik: true, api });
  Object.assign(p.episodes[0], { key: 'a'.repeat(32), _src: 'yummy_anime' });
  at(10);
  const seen = [asked.length];  // своей разметки ещё нет: не спрашиваем
  send({ ...MARKS, own: false, opening: null, ending: null, doc: p._frameSrc() });
  await settle();
  at(12);
  seen.push(asked.length);
  for (const t of [42, 43, 100, 132, 133]) { at(t); seen.push(op.hidden); }
  at(100);
  send({ type: 'asoplay:kodik-skip', shown: true, doc: p._frameSrc() });
  seen.push(op.hidden);
  send({ type: 'asoplay:kodik-skip', shown: false, doc: p._frameSrc() });
  seen.push(op.hidden);
  op.onclick();
  const jumps = posted.filter(m => m?.key === 'kodik_player_api' && m.value?.method === 'seek')
    .map(m => m.value.seconds);
  assert.deepEqual([seen, jumps, asked.map(a => a.slice(0, 2))],
    [[0, 1, true, false, false, false, true, true, false], [133], [['a'.repeat(32), p._frameSrc()]]]);
});

// Kodik в нашем кадре (свой плеер): frame-ready несёт его разметку — эндинг 20:00–23:30 без опенинга. Чужую спрашивают
// ради опенинга [42, 134]; «Следующая серия» — со своего эндинга, не с чужого 21:40
test('own stream marks: an own ending without an opening stays first after the foreign answer', async () => {
  const asked = [];
  const found = { state: 'ok', opening: [42, 134], ending: [1300, 1400] };
  const api = { kodikMarks: async (...args) => { asked.push(args); return found; } };
  const { p, send, at, op, next } = opened({ api });
  Object.assign(p.episodes[0], { key: 'a'.repeat(32), _src: 'yummy_anime' });
  send({ type: 'asoplay:frame-ready', seek: true, marks: { own: true, opening: null, ending: [1200, 1410] } });
  at(100);
  await settle();
  at(100);
  const seen = [asked.length, op.hidden];
  for (const t of [1199, 1200]) { at(t); seen.push(next.hidden); }
  assert.deepEqual(seen, [1, false, true, false]);
});
