/*
 * «Пропустить» на отрезках Kodik без названия (js/player/kodik-skips.js, решение (Б) 25.12): у Kodik в нашем кадре
 * своя разметка с frame-ready несёт skips. Кнопка видна весь отрезок, наша «Пропустить опенинг» и «Неточно?» на нём
 * скрыты и возвращаются после, нажатие перематывает к концу отрезка; разметка без опенинга и эндинга не теряется,
 * негодные отрезки отброшены; в кадре Kodik кнопки нет — там «Пропустить» показывает сам Kodik.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness, last, skipsDouble, viaLink } = require('./player-harness.cjs');

const DURATION = 1556;

// Плеер на 1-й серии из трёх, кадр — подставка (как в player-skip.test.cjs). Кнопки — подставка AsoPlayer.skips
// (skipsDouble): узлы с hidden и onclick, сначала видны, чтобы пропущенная сверка не сошла за скрытие; поиск в узле —
// тот же $, так «Неточно?» — тоже узел. shows(kind) — видна кнопка отрезка этого вида: opening — «Пропустить
// опенинг», skip — «Пропустить» отрезка Kodik. posted — сообщения кадру, at(t) — длина серии и позиция от кадра
function opened({ kodik = false } = {}) {
  const listeners = [], posted = [], nodes = new Map();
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
  const p = harness({}, {
    $, librarySkips: skipsDouble, state: { autoNext: true, user: null, backendSources: [] },
    window: { addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } },
    realtime: { refreshWatching() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    saveProgress() {}, getProgress: () => null, getWatch: () => null, ensureWatchEntry() {},
    parseEpDurationMin: () => 24,
  });
  last().Player.prototype._setupAutoNext.call(p);
  Object.assign(p, {
    episodes: [{ num: 1 }, { num: 2 }, { num: 3 }], currentEp: 0, anime: { episodes: 3, images: {} },
    _iframeEl: iframe, _playStartedAt: Date.now() - 30_000, _frameIsKodik: kodik, _seekKind: kodik ? 'kodik' : null,
  });
  const send = data => {  // из окна кадра — через связь с кадром библиотеки (viaLink)
    viaLink(p, iframe);
    listeners.forEach(fn => fn({ source: frame, origin: 'null', data }));
  };
  const at = t => {
    send({ key: 'kodik_player_duration_update', value: DURATION });
    send({ key: 'kodik_player_time_update', value: t });
  };
  const part = $('.ap-skip-part');
  return { p, send, posted, at, part, shows: kind => !part.hidden && part.kind === kind, fix: $('.sp-skip-fix') };
}

const seeks = posted => posted.filter(m => m?.type === 'asoplay:seek').map(m => m.time);

// Вид 61323 с.5: Kodik «03:25-04:56,22:24-25:56» — отрезок без вида [205, 296] и эндинг; наш опенинг по звуку
// [150, 320] с поправками зрителей шире отрезка
test('a Kodik segment shows «Пропустить» over our opening and «Неточно?», and the click seeks to its end', () => {
  const { p, send, posted, at, part, shows, fix } = opened();
  send({ type: 'asoplay:frame-ready', seek: true,
    marks: { own: true, opening: null, ending: [1344, 1556], skips: [[205, 296]] } });
  Object.assign(p, { _skipAsked: p._frameSrc(),
    _skipAnswer: { doc: p._frameSrc(), op: [150, 320], from: { op: 'audio' }, fixes: true, duration: DURATION } });
  const seen = [];
  for (const t of [180, 205, 250, 295, 296, 300]) { at(t); seen.push([!shows('opening'), !shows('skip'), fix.hidden]); }
  at(250);
  part.onclick();
  assert.deepEqual([seen, seeks(posted)], [[
    [false, true, false], [true, false, true], [true, false, true], [true, false, true],
    [false, true, false], [false, true, false]], [296]]);
});

test('marks with segments only are kept, bad segments are dropped, and each segment shows the button', () => {
  const { p, send, at, shows } = opened();
  send({ type: 'asoplay:frame-ready', seek: true, marks: { own: true, opening: null, ending: null,
    skips: [[205, 296], [500, 400], 'x', [353, 430], [1500, 1600]] } });
  const seen = [];
  for (const t of [100, 210, 300, 360, 430, 1550]) { at(t); seen.push(!shows('skip')); }
  assert.deepEqual([JSON.parse(JSON.stringify(p._ownMarks.skips)), seen],  // массивы песочницы — из другой области
    [[[205, 296], [353, 430], [1500, 1600]], [true, false, true, false, true, true]]);
});

test('no button on the Kodik frame: there Kodik shows his own «Пропустить»', () => {
  const { p, at, shows } = opened({ kodik: true });
  p._ownMarks = { doc: p._frameSrc(), opening: null, ending: null, skips: [[205, 296]] };
  at(250);
  assert.equal(shows('skip'), false);
});
