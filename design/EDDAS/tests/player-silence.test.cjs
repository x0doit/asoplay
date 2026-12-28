/*
 * Сторож тишины у Kodik (js/player/silence.js). Решение по ленте сигналов: тишина до показа — 20 с, после показа и
 * после перемотки — 30 с; ровное время — не тишина; пауза и конец серии, реклама (не дольше 3 минут), скрытая вкладка
 * и нет сети держат часы; сон компьютера — не тишина. Переходы: видео не шло — как после кадра ошибки, с плашкой
 * «Переключили на «…»»; шло — с той же секунды, плееры с перемоткой первыми; один переход на кадр; наше «играть»
 * взводит часы; некуда, уже 8 переходов или кадр не Kodik — перехода нет; другой источник ничего не дал — Kodik
 * остаётся, без «Видео пока не найдено» и «Не получилось продолжить».
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness, last } = require('./player-harness.cjs');
const { CVH, midway, settle } = require('./player-fallback-stub.cjs');

const KODIK = 'https://kodikplayer.com/seria/1/a/720p';
const T0 = 1_000_000;  // часы страницы идут не с нуля, как Date.now()

// Лента сигналов Kodik [мс, ключ, значение] и шаги часов (мс; по умолчанию раз в секунду до until); hidden(мс) и
// offline(мс) — вкладка скрыта, сети нет. Ответ — мс, когда тишина дошла до предела, или null
function tape(events, { until = 600_000, ticks = null, hidden = () => false, offline = () => false } = {}) {
  harness();
  const { silenceFresh, silenceSignal, silenceTick } = last();
  const s = silenceFresh();
  const queue = [...events];
  for (const ms of ticks || Array.from({ length: until / 1000 + 1 }, (_, i) => i * 1000)) {
    while (queue.length && queue[0][0] <= ms) {
      const [at, key, value] = queue.shift();
      silenceSignal(s, key, value, T0 + at);
    }
    if (silenceTick(s, T0 + ms, hidden(ms), offline(ms))) return ms;
  }
  return null;
}
const PLAY = [[0, 'kodik_player_play']];
// time_update с секунды видео 600: от at до to мс, шагом step
const updates = (at, to, step = 1000) => {
  const out = [];
  for (let ms = at, t = 600; ms <= to; ms += step, t += step / 1000) out.push([ms, 'kodik_player_time_update', t]);
  return out;
};

test('silence before the video went: 20 s after play; once the time grew — 30 s after the last growth', () => {
  assert.equal(tape(PLAY), 20_000);
  assert.equal(tape([...PLAY, [2000, 'kodik_player_time_update', 600]]), 20_000, 'one time is no growth');
  assert.equal(tape([...PLAY, ...updates(2000, 10_000)]), 40_000);
  assert.equal(tape([...PLAY, [1000, 'kodik_player_seek', { time: 600 }]]), 31_000, 'after a seek — 30 s');
});

test('steady time is no silence: an hour of time_update every 1.06 s, gaps up to 1.15 s', () => {
  const events = updates(1000, 3_600_000, 1060).map(([ms, key, t], i) => [ms + (i % 7 === 0 ? 90 : 0), key, t]);
  assert.equal(tape([...PLAY, ...events], { until: 3_600_000 }), null);
});

test('a pause and the end hold the clock; play again — the count from zero', () => {
  const paused = [...PLAY, ...updates(1000, 5000), [5500, 'kodik_player_pause']];
  assert.equal(tape(paused), null);
  assert.equal(tape([...paused, [300_000, 'kodik_player_play']]), 330_000);
  assert.equal(tape([...PLAY, ...updates(1000, 5000), [5500, 'kodik_player_video_ended']]), null);
});

test('an advert holds the clock until its end, at most 3 minutes', () => {
  assert.equal(tape([...PLAY, [1000, 'kodik_player_advert_started'], [100_000, 'kodik_player_advert_ended']]), 120_000);
  // Конца рекламы нет: часы стоят, пока с её начала не прошло 3 минуты (шаг на 181-й секунде), тишина — с 180-й
  assert.equal(tape([...PLAY, [1000, 'kodik_player_advert_started']]), 200_000);
});

test('a hidden tab and no network hold the clock; back — the count from zero; a sleeping computer is no silence', () => {
  const away = ms => ms >= 10_000 && ms <= 70_000;
  assert.equal(tape(PLAY, { hidden: away }), 90_000);
  assert.equal(tape(PLAY, { offline: away }), 90_000);
  const asleep = [0, 1000, 2000, 3000, 4000, 5000, 3_605_000, 3_606_000];
  assert.equal(tape(PLAY, { ticks: asleep }), null, 'an hour between two steps adds 2 s');
});

// Плеер серии с озвучками labels, текущая — Kodik (адреса кадров — urls); часы страницы — свои, run(ms) — шаги
// часов по секунде, send — сообщение Kodik сторожу, плашка поверх плеера снята — log.hidden
function kodik(labels, { urls = {}, globals = {}, alt } = {}) {
  const clock = { t: T0 }, ticks = [];
  const env = { Date: { now: () => clock.t }, setInterval: fn => ticks.push(fn), navigator: { onLine: true },
    ...globals };
  const all = { 'Озвучка A': KODIK, ...urls };
  const made = midway(labels, all, { urls: all, globals: env, alt });
  Object.assign(made.log, { hidden: 0 });
  Object.assign(made.p, { _frameIsKodik: true, hideOverlay: () => { made.log.hidden += 1; } });
  const send = (key, value) => made.p._silenceSignal({ key, value });
  const run = async ms => {
    for (let i = 0; i < ms / 1000; i++) {
      clock.t += 1000;
      ticks.forEach(fn => fn());
    }
    await settle();
  };
  return { ...made, send, run, ticks };
}
// Видео шло: время 600 и 601 через секунду
const went = async ({ send, run }) => {
  send('kodik_player_play');
  send('kodik_player_time_update', 600);
  await run(1000);
  send('kodik_player_time_update', 601);
};

test('the video did not go: like a frame error — the next dub and «Переключили на «…»», once per frame', async () => {
  const { log, loaded, send, run } = kodik(['Озвучка A', 'Озвучка B']);
  send('kodik_player_play');
  await run(19_000);
  assert.deepEqual(log.played, []);
  await run(1000);
  assert.deepEqual(log.played, ['Озвучка B']);
  await loaded();
  assert.deepEqual([log.notices, log.unavailable], [['Переключили на «B»'], 0]);
  await run(120_000);
  assert.equal(log.played.length, 1, 'one switch per frame');
});

test('the video went: from the same second after 30 s, players that seek first', async () => {
  const t = kodik(['Озвучка A', 'Озвучка B', 'Озвучка C'], { urls: { 'Озвучка C': CVH } });
  await went(t);
  await t.run(29_000);
  assert.deepEqual(t.log.played, []);
  await t.run(1000);
  assert.deepEqual(t.log.played, ['Озвучка C'], 'C seeks, so it goes before B');
  t.p._seekKind = 'frame';
  await t.loaded();
  assert.deepEqual([t.log.notices, t.log.unavailable], [['Переключили на «C» с 10:01'], 0]);
});

test('our «играть» to Kodik arms the clock', async () => {
  const { p, log, run } = kodik(['Озвучка A', 'Озвучка B']);
  delete p._resumePlay;  // настоящий, из js/player/controls.js
  const posted = [];
  Object.assign(p, { _seekKind: 'kodik', _kodikStarted: false });
  p._iframeEl.contentWindow = { postMessage: m => posted.push(m.value?.method) };
  p._resumePlay(600);
  assert.deepEqual(posted, ['play']);
  await run(20_000);
  assert.deepEqual(log.played, ['Озвучка B']);
});

test('no switch: paused, a hidden tab, no network, nowhere to go, 8 switches already, not Kodik', async () => {
  const runs = [];
  const silent = async (made, how = t => t.send('kodik_player_play')) => {
    await how(made);
    await made.run(300_000);
    runs.push(made);
  };
  await silent(kodik(['Озвучка A', 'Озвучка B']), async t => { await went(t); t.send('kodik_player_pause'); });
  const hidden = { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} };
  await silent(kodik(['Озвучка A', 'Озвучка B'], { globals: { document: hidden } }));
  await silent(kodik(['Озвучка A', 'Озвучка B'], { globals: { navigator: { onLine: false } } }));
  const lone = kodik(['Озвучка A']);
  last().state.backendSources = ['yummy_anime'];  // другого источника нет
  await silent(lone);
  const full = kodik(['Озвучка A', 'Озвучка B']);
  full.p._fallbackState(1).moves = 8;
  await silent(full);
  const other = kodik(['Озвучка A', 'Озвучка B']);
  other.p._frameIsKodik = false;
  await silent(other);
  assert.equal(other.ticks.length, 0, 'not Kodik — no clock');
  for (const t of runs) {
    assert.deepEqual([t.log.played, t.log.statuses, t.log.unavailable], [[], [], 0]);
  }
});

test('another source found nothing: Kodik stays with its dubs, no «Видео пока не найдено» or the give-up', async () => {
  for (const how of ['before', 'went']) {
    const t = kodik(['Озвучка A']);
    const dubs = t.p.currentDubs;
    if (how === 'went') await went(t);
    else t.send('kodik_player_play');
    await t.run(30_000);
    assert.deepEqual(t.log.statuses, ['Ищем у другого источника…'], how);
    assert.deepEqual([t.log.unavailable, t.log.hidden, t.log.played], [0, 1, []], how);
    assert.equal(t.p.currentDubs, dubs, how);
    assert.equal(t.p._fallback.at, undefined, `${how}: no same-second mode left`);
    await t.run(120_000);
    assert.equal(t.log.statuses.length, 1, `${how}: once per frame`);
  }
});
