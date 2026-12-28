/*
 * Пересоздание нашего кадра плеера по его просьбе (js/player/frame-reload.js): чья просьба берётся, какая позиция,
 * игра, качество и скорость; два раза за 10 минут на серию; отказ кадру; проверка сервера; новое окно кадра со свежей
 * громкостью, качеством и скоростью после #; перемотка после его frame-ready, а пуск — только если зритель хотел показ.
 * Подключение в плеере (js/player/) — player-frame-reload.test.cjs.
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
const NO = { type: "asoplay:frame-reload-no" };
const ask = (time = 754, extra = {}) => ({ type: "asoplay:frame-reload", time, why: "retries", ...extra });
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Окно кадра в контейнере: cloneNode копирует атрибуты, replaceWith ставит новое на место. */
function frameElement(box, src) {
  return {
    src, attrs: { sandbox: "allow-scripts allow-presentation", class: "player-frame" },
    contentWindow: { posted: [], postMessage(m) { this.posted.push(m); } },
    cloneNode() { const copy = frameElement(box, this.src); copy.attrs = { ...this.attrs }; return copy; },
    replaceWith(other) { box[box.indexOf(this)] = other; },
  };
}

function player() {
  const box = [];
  const iframe = frameElement(box, SRC);
  box.push(iframe);
  const calls = [];
  const p = { _iframeEl: iframe, _frameRecover: true, _playing: true, destroyed: false,
    _frameWindow() { return this._iframeEl?.contentWindow; },  // окно кадра (frameWindow, js/player/remote.js)
    episodes: [{ num: 5 }, { num: 6 }], currentEp: 0,
    _setSeek(kind) { calls.push(["seek", kind]); this._frameRecover = false; },
    _resumePlay(at, opts) { calls.push(["resume", at, opts]); } };
  return { p, box, calls, iframe };
}
// Просьба из нынешнего окна кадра (он сказал recover) и ответ сервера
async function asks(binding, p, data = ask()) {
  p._frameRecover = true;
  const frame = p._iframeEl;
  binding.message(data, { source: frame.contentWindow });
  await flush();
  return frame;
}

test("only our frame's request that said recover, with a finite position ≥ 0; two reloads in 10 minutes", async () => {
  const { decide, WINDOW_MS } = await reload;
  const now = 1e6, ok = { fromOurFrame: true, recover: true, history: [], now };
  assert.deepEqual(decide(ask(300, { play: false, quality: "360p", rate: 1.5 }), ok),
    { reload: true, time: 300, play: false, quality: "360p", rate: 1.5, recent: [now] });
  assert.deepEqual(decide(ask(300, { quality: "x".repeat(33), rate: 9 }), ok),
    { reload: true, time: 300, play: true, quality: "", rate: 1, recent: [now] }, "odd values fall back");
  assert.equal(decide(ask(300), { ...ok, fromOurFrame: false }), null);
  assert.equal(decide(ask(300), { ...ok, recover: false }), null);
  for (const bad of [NaN, Infinity, -1, "300", null]) assert.equal(decide(ask(bad), ok), null, String(bad));
  assert.equal(decide({ type: "asoplay:seek", time: 1 }, ok), null);
  const two = [now - 2000, now - 1000];
  assert.deepEqual(decide(ask(), { ...ok, history: two }), { refuse: true });
  assert.deepEqual(decide(ask(0), { ...ok, history: [now - WINDOW_MS, now - 1000] }).recent, [now - 1000, now],
    "ten minutes ago no longer counts");
});

test("the server answers: a new window at the same address, quality and speed after #, seek, play only if it did",
  async () => {
    const { bindFrameReload } = await reload;
    const { p, box, calls, iframe } = player();
    const probed = [];
    const binding = bindFrameReload(p, { now: () => 5000,
      frameUrl: (src, extra) => src.split("#")[0] + "#" + JSON.stringify(extra),
      probe: (src) => { probed.push(src); return Promise.resolve(true); } });
    await asks(binding, p, ask(754, { play: false, quality: "360p", rate: 1.5 }));
    const fresh = p._iframeEl;
    assert.deepEqual([probed, fresh !== iframe, box[0] === fresh], [[SRC], true, true]);
    assert.deepEqual([fresh.src, fresh.attrs],
      ['https://asoplay.test/player/frame?url=x#{"quality":"360p","rate":1.5}', iframe.attrs]);
    assert.deepEqual([p._playing, calls], [false, [["seek", null]]]);
    binding.ready();
    binding.ready();
    assert.deepEqual(calls, [["seek", null], ["resume", 754, { play: false }]], "the position goes there once");
  });

test("the episode changed before the new frame was ready: no seek into the next one", async () => {
  const { bindFrameReload } = await reload;
  const { p, calls } = player();
  const binding = bindFrameReload(p, { probe: () => Promise.resolve(true) });
  await asks(binding, p);
  p._iframeEl.src = "https://asoplay.test/player/frame?url=episode-6";  // новая серия в том же окне
  binding.ready();
  assert.deepEqual(calls, [["seek", null]]);
});

test("another window, an old frame without recover or another message: nothing happens", async () => {
  const { bindFrameReload } = await reload;
  const { p, calls, iframe } = player();
  let probes = 0;
  const binding = bindFrameReload(p, { probe: () => { probes += 1; return Promise.resolve(true); } });
  assert.equal(binding.message(ask(), { source: { postMessage() {} } }), true);
  p._frameRecover = false;
  assert.equal(binding.message(ask(), { source: iframe.contentWindow }), true);
  assert.equal(binding.message({ type: "asoplay:frame-ready" }, { source: iframe.contentWindow }), false);
  await flush();
  assert.deepEqual([probes, p._iframeEl === iframe, calls], [0, true, []]);
});

test("two reloads per episode in 10 minutes: the third is refused, another episode has its own two", async () => {
  const { bindFrameReload, WINDOW_MS } = await reload;
  const { p } = player();
  let clock = 0;
  const binding = bindFrameReload(p, { now: () => clock, probe: () => Promise.resolve(true) });
  await asks(binding, p);
  clock = 60000;
  await asks(binding, p);
  clock = 120000;
  const third = await asks(binding, p);
  assert.deepEqual([p._iframeEl === third, third.contentWindow.posted], [true, [NO]]);
  p.currentEp = 1;  // серия 6: свои два раза
  const other = await asks(binding, p);
  assert.notEqual(p._iframeEl, other);
  p.currentEp = 0;
  clock = WINDOW_MS + 1;
  const later = await asks(binding, p);
  assert.notEqual(p._iframeEl, later, "ten minutes later episode 5 may again");
});

test("the server is not alive: the frame is told to wait (frame-down), not counted; stale requests are dropped",
  async () => {
    const { bindFrameReload } = await reload;
    const { p, calls, iframe } = player();
    const answers = [false, true, true, true, true];
    const binding = bindFrameReload(p, { probe: () => Promise.resolve(answers.shift()), later: () => {} });
    await asks(binding, p);
    assert.deepEqual([p._iframeEl === iframe, iframe.contentWindow.posted, calls],
      [true, [{ type: "asoplay:frame-down" }], []]);
    await asks(binding, p);
    assert.notEqual(p._iframeEl, iframe, "waiting for the server did not use up a reload");
    const stale = (change) => {
      const frame = p._iframeEl;
      p._frameRecover = true;
      binding.message(ask(), { source: frame.contentWindow });
      change(frame);  // пока ждали сервер
      return flush().then(() => [p._iframeEl, frame.contentWindow.posted]);
    };
    const a = p._iframeEl;
    assert.deepEqual(await stale((f) => { f.src = "https://asoplay.test/player/frame?url=next"; }), [a, []]);
    const other = frameElement([], SRC);
    assert.deepEqual(await stale(() => { p._iframeEl = other; }), [other, []], "another window took its place");
    p._iframeEl = a;
    a.src = SRC;
    assert.deepEqual(await stale(() => { p.destroyed = true; }), [a, []], "the player is gone");
  });

test("the server check: /health/live at the frame's address; an opaque answer counts, an error or timeout not",
  async () => {
    const { reachable } = await reload;
    const seen = [];
    const answer = (res) => (url, init) => { seen.push([url, init.mode, init.cache]); return Promise.resolve(res); };
    assert.equal(await reachable(SRC, { fetchImpl: answer({ type: "basic", ok: true }) }), true);
    assert.deepEqual(seen, [["https://asoplay.test/health/live", "no-cors", "no-store"]]);
    assert.equal(await reachable(SRC, { fetchImpl: answer({ type: "basic", ok: false }) }), false);
    assert.equal(await reachable(SRC, { fetchImpl: answer({ type: "opaque", ok: false }) }), true);
    assert.equal(await reachable(SRC, { fetchImpl: () => Promise.reject(new TypeError("Failed to fetch")) }), false);
    const hang = (url, init) => new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("abort")));
    });
    assert.equal(await reachable(SRC, { fetchImpl: hang, timeoutMs: 20 }), false);
    assert.equal(await reachable("not a url", { fetchImpl: answer({ type: "basic", ok: true }) }), false);
    let signal = null;
    await reachable(SRC, { timeoutMs: 20,
      fetchImpl: (url, init) => { signal = init.signal; return Promise.resolve({ ok: true }); } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(signal.aborted, false, "an answered check leaves no timer behind");
  });
