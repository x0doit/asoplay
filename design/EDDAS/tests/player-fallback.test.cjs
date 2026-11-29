/*
 * Переход к другому плееру, когда кадр не играет (js/player/fallback.js): сообщение кадра asoplay:frame-error до
 * показа — следующая озвучка серии (озвучки раньше субтитров, неудачные пропускаются), потом другой источник без
 * тех, где пробовать нечего; предел — 8 переходов на серию; «Видео пока не найдено» — только когда пробовать нечего;
 * played — перехода нет; один переход на адрес кадра; выбор зрителя не меняется; playDub без видео — тот же переход,
 * а не другая озвучка под чужой подписью.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness, last } = require('./player-harness.cjs');

const ERROR = { type: 'asoplay:frame-error', reason: 'not_found', played: false };
const dub = (label, src = 'yummy_anime') => ({ label, _sourceKey: `k-${label}`, _src: src });

/** Плеер серии 1 с озвучками labels у yummy_anime. Кадр — один элемент: playDub после ответа сервера меняет ему адрес
 *  (urls[подпись] или свой у каждой озвучки) и помнит, что включил; другой источник — alt(skip). */
function player(labels, { alt = async () => null, api = {}, urls = {}, noVideo = [] } = {}) {
  const p = harness(api);
  const log = { played: [], notices: [], unavailable: 0, statuses: [], skips: [] };
  const frameOf = label => urls[label] || `/player/frame?url=${encodeURIComponent(label)}`;
  Object.assign(p, {
    episodes: [{ num: 1, key: 'e1' }, { num: 2, key: 'e2' }], currentEp: 0, _activeSource: 'yummy_anime',
    currentDubs: labels.map(label => dub(label)), currentDubIdx: 0, _iframeEl: { src: frameOf(labels[0]) },
    renderDubs() {}, status: m => log.statuses.push(m),
    _flashPlayerNotice: text => log.notices.push(text),
    renderUnavailable: () => { log.unavailable += 1; },
    // Как настоящий playDub: у озвучек из noVideo видео нет — сам уходит в следующий переход, без кадра (false)
    playDub: async i => {
      await null;  // ответ сервера
      p.currentDubIdx = i;
      log.played.push(p.currentDubs[i].label);
      if (noVideo.includes(p.currentDubs[i].label)) { p._fallbackNext(); return false; }
      p._iframeEl.src = frameOf(p.currentDubs[i].label);
      return true;
    },
    _tryAlternativeSourceForEpisode: async (num, reqId, skip) => { log.skips.push([...skip]); return alt(skip); },
  });
  return { p, log };
}

/** Кадр шлёт data, и все переходы, что оно вызвало, доходят до конца */
async function frameError(p, data = ERROR) {
  p._handleFrameErrorMessage(data);
  for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r));
}

test('a frame error before playback switches to the next dub: voice before subtitles, failed skipped', async () => {
  const { p, log } = player(['Озвучка A', 'Субтитры B', 'Озвучка C']);
  await frameError(p);
  assert.deepEqual(log.played, ['Озвучка C']);
  assert.deepEqual(log.notices, ['Переключили на «Озвучка C»']);
  await frameError(p);
  assert.deepEqual(log.played, ['Озвучка C', 'Субтитры B'], 'then the subtitles, never A again');
});

test('played: true — no switch (the frame restores itself); two errors from one address — one switch', async () => {
  const { p, log } = player(['Озвучка A', 'Озвучка B', 'Озвучка C']);
  await frameError(p, { ...ERROR, played: true });
  assert.deepEqual([log.played, log.notices, log.unavailable], [[], [], 0]);
  p._handleFrameErrorMessage(ERROR);
  p._handleFrameErrorMessage(ERROR);  // тот же кадр ещё раз, пока переход ждёт сервер
  await frameError(p, { type: 'asoplay:other' });
  assert.deepEqual(log.played, ['Озвучка B']);
});

test('the next dub with the same frame address is skipped at once: that frame would never say it again', async () => {
  const urls = { 'Озвучка A': '/same', 'Озвучка B': '/same' };
  const { p, log } = player(['Озвучка A', 'Озвучка B', 'Озвучка C'], { urls });
  await frameError(p);
  assert.deepEqual(log.played, ['Озвучка B', 'Озвучка C']);
  assert.deepEqual(log.notices, ['Переключили на «Озвучка C»']);
});

test('no dub left — another source without the exhausted ones; its dub by the viewer\'s choice', async () => {
  const other = [dub('Озвучка X', 'oldyummy'), dub('Озвучка Y', 'oldyummy')];
  const { p, log } = player(['Озвучка A'], { alt: async () => ({ ep: { num: 1 }, dubs: other }) });
  await frameError(p);
  assert.deepEqual(log.skips, [['yummy_anime']]);
  assert.equal(log.statuses[0], 'Ищем у другого источника…');
  assert.deepEqual([log.played, p.currentDubs.map(d => d.label)], [['Озвучка X'], ['Озвучка X', 'Озвучка Y']]);
  assert.deepEqual(log.notices, ['Переключили на «Озвучка X»']);
});

test('nothing left anywhere — «Видео пока не найдено», and only then', async () => {
  const { p, log } = player(['Озвучка A', 'Озвучка B']);
  await frameError(p);
  assert.equal(log.unavailable, 0);
  await frameError(p);
  assert.deepEqual([log.played, log.unavailable], [['Озвучка B'], 1]);
});

test('no more than 8 switches an episode, and a new episode starts with a clean slate', async () => {
  const { p, log } = player(Array.from({ length: 12 }, (_, i) => `Озвучка ${i}`));
  for (let i = 0; i < 10; i++) await frameError(p);
  assert.equal(log.played.length, 8);
  assert.equal(log.unavailable, 1, 'the frame left after the limit errs once more — the same address, no second plate');
  p.currentEp = 1;
  p.currentDubIdx = 1;
  p._iframeEl.src = '/player/frame?url=ep2';
  await frameError(p);
  assert.equal(log.played.at(-1), 'Озвучка 0', 'a dub that failed in episode 1 may play in episode 2');
});

test('the viewer\'s saved dub stays as it was', async () => {
  const { p } = player(['Озвучка A', 'Озвучка B']);
  p._sessionDubKey = 'a';
  await frameError(p);
  assert.equal(p._sessionDubKey, 'a');
});

test('playDub with no video moves on instead of «Нет видео», never playing another dub under this label', async () => {
  const calls = [];
  const { p, log } = player(['Озвучка A', 'Озвучка B'], { api: {
    backendVideos: async key => { calls.push(key); return []; },
    backendSources: async () => [{ name: 'Озвучка B', key: 'k-B2' }],
  } });
  delete p.playDub;  // настоящий playDub
  const moves = [];
  p._fallbackNext = async () => { moves.push(p.currentDubIdx); };
  await p.playDub(0);
  assert.deepEqual(calls, ['k-Озвучка A'], 'no video of «Озвучка B» under the label «Озвучка A»');
  assert.deepEqual(moves, [0]);
  assert.ok(!log.statuses.some(m => /^Нет видео/.test(m)));
});

test('the message reaches the switch through the page listener, from the player frame only', async () => {
  const listeners = [];
  const frame = {};
  const p = harness({}, {
    state: { autoNext: true, user: null, backendSources: [] },
    window: { addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } },
    realtime: { refreshWatching() {} }, saveProgress() {}, getProgress: () => null, getWatch: () => null,
    ensureWatchEntry() {}, parseEpDurationMin: () => 24,
  });
  last().Player.prototype._setupAutoNext.call(p);
  const moves = [];
  Object.assign(p, { episodes: [{ num: 1 }], _iframeEl: { contentWindow: frame, src: '/player/frame?url=a' },
    _fallbackNext: async () => { moves.push('next'); } });
  listeners.forEach(fn => fn({ source: {}, origin: 'https://evil.test', data: ERROR }));
  assert.deepEqual(moves, [], 'not from the player frame');
  listeners.forEach(fn => fn({ source: frame, origin: 'null', data: ERROR }));
  assert.deepEqual(moves, ['next']);
});

test('the real search for another source skips the sources where there is nothing left to try', async () => {
  const p = harness({ backendSources: async () => [{ name: 'Озвучка X', key: 'x-key' }] });
  p._activeSource = 'yummy_anime';
  p.sources['backend:oldyummy'] = { episodes: [{ num: 1, name: 'Episode 1', key: 'oy-key', _src: 'oldyummy' }] };
  assert.equal(await p._tryAlternativeSourceForEpisode(1, 1, new Set(['oldyummy'])), null);
  const found = await p._tryAlternativeSourceForEpisode(1, 1, new Set());
  assert.equal(found.dubs[0]._src, 'oldyummy');
});

test('a next dub with no video leaves the switch to playDub: one source search, no plate for that dub', async () => {
  const { p, log } = player(['Озвучка A', 'Озвучка B'], { noVideo: ['Озвучка B'] });
  await frameError(p);
  assert.deepEqual([log.played, log.skips.length, log.unavailable], [['Озвучка B'], 1, 1]);
  assert.deepEqual(log.notices, [], 'no «Переключили на «Озвучка B»» — it gave no video');
});

test('a frame that starts playing clears its address: a later error from it counts again', async () => {
  const { p } = player(['Озвучка A', 'Озвучка B']);
  await frameError(p);
  assert.equal(p._fallbackSrc, '/player/frame?url=' + encodeURIComponent('Озвучка A'));
  p._trackPlaying({ key: 'kodik_player_play' });
  assert.equal(p._fallbackSrc, '');
});
