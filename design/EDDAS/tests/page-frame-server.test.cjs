/*
 * Страница и кадр, пока просьба ждёт (js/player/frame-reload.js): желание зрителя меняет пуск нового кадра, снятая
 * просьба не пересоздаёт кадр, чужое окно не в счёт; проверка сервера по просьбе кадра — жив: молчим; нет:
 * frame-down, /health/live каждые 5 с до срока кадра, ожил — frame-up; повторная просьба (▶) — проверка сразу и без
 * второй очереди; сервер не жив перед пересозданием — тот же путь ожидания; кадр сменился — перестаём.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const source = readFileSync(join(__dirname, "../js/player/frame-reload.js"), "utf8");
const reload = import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const SRC = "https://asoplay.test/player/frame?url=x#asoplay=old";
const CHECK = { type: "asoplay:frame-check", wait: 30000 };
const flush = () => new Promise((resolve) => setImmediate(resolve));

function frameElement(src) {
  return { src, contentWindow: { posted: [], postMessage(m) { this.posted.push(m.type); } },
    cloneNode() { return frameElement(this.src); }, replaceWith() {} };
}
// Плеер, сервер с ответами по очереди (answers; кончились — ждёт gate.open), часы и таймер вручную
async function setup(answers = []) {
  const { bindFrameReload } = await reload;
  const iframe = frameElement(SRC), calls = [], timers = [], clock = { now: 0 };
  const p = { _iframeEl: iframe, _frameRecover: true, destroyed: false, episodes: [{ num: 5 }], currentEp: 0,
    _setSeek() {}, _resumePlay(at, opts) { calls.push([at, opts.play]); },
    _frameWindow() { return this._iframeEl?.contentWindow; } };
  let probes = 0;
  const gate = { open: null };
  const probe = () => {
    probes += 1;
    if (answers.length) return Promise.resolve(answers.shift());
    return new Promise((resolve) => { gate.open = resolve; });
  };
  const binding = bindFrameReload(p, { probe, now: () => clock.now, later: (fn, ms) => timers.push({ fn, ms }) });
  const send = (data, from = p._iframeEl.contentWindow) => binding.message(data, { source: from });
  // Следующая проверка по таймеру: часы вперёд на его срок
  const tick = async () => {
    const t = timers.shift();
    clock.now += t.ms;
    t.fn();
    await flush();
  };
  return { p, iframe, calls, timers, clock, gate, binding, send, tick, probes: () => probes,
    posted: () => iframe.contentWindow.posted };
}
const ask = { type: "asoplay:frame-reload", time: 754, why: "source", play: false, quality: "", rate: 1 };

test("a wish sent while the server is checked decides whether the new frame plays", async () => {
  const t = await setup();
  t.send(ask);
  assert.equal(t.send({ type: "asoplay:frame-reload-wish", play: true }), true);
  t.gate.open(true);
  await flush();
  assert.notEqual(t.p._iframeEl, t.iframe);
  t.binding.ready();
  assert.deepEqual(t.calls, [[754, true]]);
});

test("a request taken back is not rebuilt; a wish or a cancel from another window is nothing", async () => {
  const t = await setup();
  t.send(ask);
  const stranger = { postMessage() {} };
  t.send({ type: "asoplay:frame-reload-cancel" }, stranger);
  t.send({ type: "asoplay:frame-reload-wish", play: true }, stranger);
  t.send({ type: "asoplay:frame-reload-cancel" });
  t.gate.open(true);
  await flush();
  assert.deepEqual([t.p._iframeEl === t.iframe, t.posted()], [true, []]);
  const u = await setup([true]);
  u.send(ask);
  u.send({ type: "asoplay:frame-reload-wish", play: true }, stranger);
  await flush();
  u.binding.ready();
  assert.deepEqual(u.calls, [[754, false]], "the stranger's wish did not count");
});

test("the server check: alive is silence; not — frame-down, /health/live every 5 s, alive — frame-up", async () => {
  const t = await setup([true]);
  assert.equal(t.send(CHECK), true);
  await flush();
  assert.deepEqual([t.posted(), t.timers], [[], []]);
  const u = await setup([false, false, true]);
  u.send(CHECK);
  await flush();
  assert.deepEqual([u.posted(), u.timers.map((x) => x.ms)], [["asoplay:frame-down"], [5000]]);
  await u.tick();
  await u.tick();
  assert.deepEqual([u.posted(), u.probes(), u.timers], [["asoplay:frame-down", "asoplay:frame-up"], 3, []]);
});

test("the checks last as long as the frame asked and stop when the frame changes or a stranger asks", async () => {
  const t = await setup(Array(10).fill(false));
  t.send(CHECK);
  await flush();
  while (t.timers.length) await t.tick();
  assert.deepEqual([t.probes(), t.clock.now, t.posted()], [7, 30000, ["asoplay:frame-down"]], "0, 5, … 30 s");
  const short = await setup(Array(10).fill(false));
  short.send({ type: "asoplay:frame-check", wait: 10000 });
  await flush();
  while (short.timers.length) await short.tick();
  assert.equal(short.probes(), 3);
  const u = await setup([false, false]);
  u.send(CHECK);
  await flush();
  u.p._iframeEl = frameElement(SRC);  // другая серия или пересоздание
  await u.tick();
  assert.deepEqual([u.posted(), u.timers], [["asoplay:frame-down"], []]);
  const v = await setup([false]);
  v.send(CHECK, { postMessage() {} });
  v.p._frameRecover = false;
  v.send(CHECK);
  await flush();
  assert.equal(v.probes(), 0);
});

test("▶ while waiting asks again: an extra check at once, the old queue does not double it", async () => {
  const t = await setup([false, true]);
  t.send(CHECK);
  await flush();
  t.send(CHECK);  // зритель нажал ▶: проверить сейчас
  await flush();
  assert.deepEqual([t.posted(), t.probes()], [["asoplay:frame-down", "asoplay:frame-up"], 2]);
  await t.tick();  // таймер прежней очереди — пустой
  assert.equal(t.probes(), 2);
});

test("the server is not alive before a rebuild: the frame waits for it the same way, and it comes back", async () => {
  const t = await setup([false, false, true]);
  t.send(ask);
  await flush();
  assert.deepEqual([t.posted(), t.p._iframeEl === t.iframe], [["asoplay:frame-down"], true]);
  await t.tick();
  await t.tick();
  assert.deepEqual([t.posted(), t.probes()], [["asoplay:frame-down", "asoplay:frame-up"], 3]);
});

test("without a deadline from the frame (and after a failed rebuild check) the page waits 30 s", async () => {
  const t = await setup(Array(20).fill(false));
  t.send({ type: "asoplay:frame-check", wait: 1e9 });  // чужой срок — свой
  await flush();
  while (t.timers.length) await t.tick();
  assert.deepEqual([t.probes(), t.clock.now], [7, 30000]);
  const u = await setup(Array(20).fill(false));
  u.send(ask);
  await flush();
  while (u.timers.length) await u.tick();
  assert.deepEqual([u.probes(), u.clock.now, u.posted()], [7, 30000, ["asoplay:frame-down"]]);
});

test("a stale check that fails after a newer one answered does not say «down»", async () => {
  const { bindFrameReload } = await reload;
  const iframe = frameElement(SRC), waiting = [];
  const p = { _iframeEl: iframe, _frameRecover: true, destroyed: false, episodes: [], currentEp: 0,
    _frameWindow() { return this._iframeEl?.contentWindow; } };
  const binding = bindFrameReload(p, { probe: () => new Promise((resolve) => waiting.push(resolve)), later: () => {} });
  binding.message(CHECK, { source: iframe.contentWindow });
  binding.message(CHECK, { source: iframe.contentWindow });  // ▶: проверка сразу, первая ещё в пути
  waiting[1](true);
  await flush();
  waiting[0](false);
  await flush();
  assert.deepEqual(iframe.contentWindow.posted, []);
});
