/*
 * Пуск следующей серии после автоперехода (js/player/next-play.js, жалоба №5): наш кадр — один asoplay:play после
 * frame-ready новой серии, без перемотки; Kodik — его API play через 300 мс после загрузки документа, часы тишины не
 * взведены; зритель сменил серию или озвучку до готовности кадра — пуска нет.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness, last, viaLink } = require('./player-harness.cjs');

const DURATION = 1420;
const settle = () => new Promise(resolve => setImmediate(resolve));

// Плеер на 1-й серии из трёх, открытой полминуты назад. Кадр — подставка: send — его сообщение странице, posted — что
// страница послала кадру, loads — слушатели загрузки, timers — отложенные вызовы. playEpisode — как настоящий: новый
// запрос серии и новый адрес того же кадра; вид перемотки у Kodik — сразу, у нашего кадра — по его frame-ready
function opened({ kodik = false } = {}) {
  const listeners = [], posted = [], loads = [], timers = [];
  const frame = { postMessage: data => posted.push(data) };
  const iframe = { contentWindow: frame, src: 'http://127.0.0.1:8787/player/frame?url=ep1',
    addEventListener: (type, fn) => { if (type === 'load') loads.push(fn); } };
  const p = harness({}, {
    state: { autoNext: true, user: null, backendSources: [] },
    window: { addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } },
    realtime: { refreshWatching() {} },
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout() {},
    saveProgress() {}, getProgress: () => null, getWatch: () => null, ensureWatchEntry() {},
    parseEpDurationMin: () => 24,
  });
  last().Player.prototype._setupAutoNext.call(p);
  Object.assign(p, {
    episodes: [{ num: 1 }, { num: 2 }, { num: 3 }], currentEp: 0, anime: { episodes: 3, images: {} },
    _iframeEl: iframe, _playStartedAt: Date.now() - 30_000,
    playEpisode(i) {
      this._reqId = (this._reqId || 0) + 1;
      this.currentEp = i;
      iframe.src = `http://127.0.0.1:8787/player/frame?url=ep${i + 1}`;
      this._seekKind = kodik ? 'kodik' : null;
      return Promise.resolve();
    },
  });
  const send = data => {  // из окна кадра — через связь с кадром библиотеки (viaLink)
    viaLink(p, iframe);
    listeners.forEach(fn => fn({ source: frame, origin: 'null', data }));
  };
  const ended = () => {
    send({ key: 'kodik_player_duration_update', value: DURATION });
    for (const t of [8, DURATION - 5, DURATION - 2, DURATION]) send({ key: 'kodik_player_time_update', value: t });
    send({ key: 'kodik_player_video_ended' });
  };
  return { p, send, posted, loads, timers, iframe, ended };
}

const plays = posted => posted.filter(m => m?.type === 'asoplay:play');
const seeks = posted => posted.filter(m => m?.type === 'asoplay:seek');
const kodikPlays = posted => posted.filter(m => m?.key === 'kodik_player_api' && m.value?.method === 'play');

test('our frame: after the auto-next, frame-ready of the new episode gets one play and no seek', async () => {
  const { p, send, posted, ended } = opened();
  ended();
  assert.equal(p.currentEp, 1, 'the auto-next moved on');
  await settle();
  send({ type: 'asoplay:frame-ready', seek: true });
  send({ type: 'asoplay:frame-ready', seek: true });
  assert.deepEqual([plays(posted).length, seeks(posted).length], [1, 0]);
});

test('Kodik: its API play 300 ms after the new frame loads, once; the silence clock is not armed', async () => {
  const { p, posted, loads, timers, ended } = opened({ kodik: true });
  let wants = 0;
  p._silenceWant = () => { wants += 1; };
  ended();
  await settle();
  assert.equal(loads.length, 1, 'one load listener on the frame');
  const before = timers.length;
  loads[0]();
  const settled = timers.slice(before);
  assert.deepEqual(settled.map(t => t.ms), [300]);
  settled[0].fn();
  settled[0].fn();
  assert.deepEqual([kodikPlays(posted).length, plays(posted).length, wants], [1, 0, 0]);
});

test('the viewer switched the episode or the dub before the new frame was ready: no play', async () => {
  const episode = opened();
  episode.ended();
  await settle();
  episode.p.playEpisode(2);  // щелчок по серии: новый запрос, пуск не взведён
  await settle();
  episode.send({ type: 'asoplay:frame-ready', seek: true });
  const dub = opened();
  dub.ended();
  await settle();
  dub.iframe.src = 'http://127.0.0.1:8787/player/frame?url=other-dub';  // другая озвучка — тот же запрос серии
  dub.send({ type: 'asoplay:frame-ready', seek: true });
  // Озвучка выбрана в меню, пока серия грузилась: загрузка кончается позже выбора, пуск снят выбором зрителя
  const early = opened();
  let finish = () => {};
  early.p.playEpisode = function (i) {
    this._reqId = (this._reqId || 0) + 1;
    this.currentEp = i;
    return new Promise(resolve => {
      finish = () => { early.iframe.src = `${early.iframe.src}&ep=${i + 1}`; resolve(); };
    });
  };
  early.ended();
  Object.assign(early.p, { currentDubs: [{ label: 'Озвучка B' }], playDub: () => Promise.resolve(true) });
  last().playDubOrNotice(early.p, 0);
  finish();
  await settle();
  early.send({ type: 'asoplay:frame-ready', seek: true });
  assert.deepEqual([plays(episode.posted).length, plays(dub.posted).length, plays(early.posted).length], [0, 0, 0]);
});
