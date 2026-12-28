/*
 * Переход посреди серии (js/player/midway.js) в связке с пересозданием кадра (js/player/frame-reload.js): первая
 * просьба — пересоздание, вторая за 10 минут — в _midwaySwitch со временем и желанием зрителя (вид плеера выключен,
 * П18, — уже первая), отказ — после проверки сервера; плашка без позиции — без времени; destroy снимает ожидание
 * вкладки. Решения и плашки —
 * player-midway.test.cjs.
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
const { CVH, midway, settle } = require('./player-fallback-stub.cjs');

// Связка с пересозданием кадра (js/player/frame-reload.js): настоящий модуль, плеер — заглушка с _midwaySwitch
const reload = import(`data:text/javascript;base64,${
  Buffer.from(readFileSync(join(__dirname, '../js/player/frame-reload.js'), 'utf8')).toString('base64')}`);
const flush = () => new Promise(resolve => setImmediate(resolve));

function framePlayer(switches) {
  const box = [];
  const element = src => ({ src, contentWindow: { posted: [], postMessage(m) { this.posted.push(m); } },
    cloneNode() { return element(this.src); }, replaceWith(other) { box[box.indexOf(this)] = other; } });
  const calls = [];
  const p = { _iframeEl: element('https://asoplay.test/player/frame?url=x'), _frameRecover: true, destroyed: false,
    episodes: [{ num: 5 }], currentEp: 0, _setSeek() {}, _resumePlay() {},
    _frameWindow() { return this._iframeEl?.contentWindow; },
    _midwaySwitch(at, play) { calls.push([at, play]); return switches.shift(); } };
  box.push(p._iframeEl);
  return { p, calls, box };
}
async function request(binding, p, data) {
  p._frameRecover = true;
  const win = p._iframeEl.contentWindow;
  binding.message({ type: 'asoplay:frame-reload', time: 754, why: 'retries', ...data }, { source: win });
  await flush();
  return win;
}

test('frame-reload: the first request rebuilds; the second in 10 minutes goes to the switch with time and play',
  async () => {
    const { bindFrameReload } = await reload;
    const { p, calls, box } = framePlayer([true]);
    const binding = bindFrameReload(p, { probe: () => Promise.resolve(true), now: () => 1e6 });
    await request(binding, p, {});
    assert.deepEqual(calls, [], 'the first is a rebuild');
    const rebuilt = box[0];
    await request(binding, p, { play: false });
    assert.deepEqual(calls, [[754, false]]);
    assert.equal(box[0], rebuilt, 'switched: no second rebuild');
  });

test('frame-reload: the kind of the playing dub is off (П18, _kindOff) — the first request already switches',
  async () => {
    const { bindFrameReload } = await reload;
    const { p, calls, box } = framePlayer([true]);
    p._kindOff = () => true;
    const binding = bindFrameReload(p, { probe: () => Promise.resolve(true), now: () => 1e6 });
    const first = box[0];
    await request(binding, p, {});
    assert.deepEqual(calls, [[754, true]]);
    assert.equal(box[0], first, 'no rebuild');
  });

test('frame-reload: a switch that cannot happen — a second rebuild, then a refusal after the server check',
  async () => {
    const { bindFrameReload } = await reload;
    const { p, calls, box } = framePlayer([false, false]);
    let probes = 0;
    const binding = bindFrameReload(p, { probe: () => { probes += 1; return Promise.resolve(true); }, now: () => 1e6 });
    await request(binding, p, {});
    await request(binding, p, {});
    assert.equal(probes, 2);
    const second = box[0];
    const win = await request(binding, p, {});
    assert.deepEqual(calls, [[754, true], [754, true]]);
    assert.equal(probes, 3, 'the refusal waits for the server check now');
    assert.equal(box[0], second, 'no third rebuild');
    assert.deepEqual(win.posted, [{ type: 'asoplay:frame-reload-no' }]);
  });

test('no position (0): the plate has no time, as in H2; destroy drops the waiting tab listener', async () => {
  const { p, log, loaded } = midway(['Озвучка A', 'Озвучка B'], { 'Озвучка B': CVH });
  p._midwaySwitch(0, true);
  await settle();
  p._seekKind = 'frame';
  await loaded();
  assert.deepEqual(log.notices, ['Переключили на «B»']);
  const doc = { visibilityState: 'hidden', added: [], removed: [],
    addEventListener(type, fn) { this.added.push([type, fn]); },
    removeEventListener(type, fn) { this.removed.push([type, fn]); } };
  // destroy снимает таймеры — в песочнице их нет, даём пустые
  const globals = { document: doc, clearTimeout() {}, clearInterval() {} };
  const hid = midway(['Озвучка A', 'Озвучка B'], {}, { globals });
  hid.p._midwaySwitch(600, true);
  hid.p.destroy();
  const added = doc.added.find(([type]) => type === 'visibilitychange');
  assert.ok(added);
  assert.ok(doc.removed.some(([type, fn]) => type === 'visibilitychange' && fn === added[1]));
});
