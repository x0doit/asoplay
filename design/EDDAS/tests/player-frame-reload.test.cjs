/*
 * Пересоздание нашего кадра в плеере (js/player/): frame-ready с recover включает приём просьбы, просьба кадра через
 * _onMessage заменяет окно кадра адресом с громкостью, качеством и скоростью после # (_frameReloadUrl), новый
 * frame-ready перематывает, а asoplay:play шлёт, только если зритель хотел показ (_resumePlay). Модуль — настоящий
 * js/player/frame-reload.js, сервер отвечает подменой.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { browserModule, harness, last, viaLink } = require("./player-harness.cjs");

const { bindFrameReload } = browserModule("js/player/frame-reload.js");
const BASE = "http://127.0.0.1:8787/player/frame?url=x";
const flush = () => new Promise((resolve) => setImmediate(resolve));
const plain = (x) => JSON.parse(JSON.stringify(x));  // объекты из песочницы плеера — с её прототипами

function frameElement(src) {
  return { src, contentWindow: { posted: [], postMessage(m) { this.posted.push(m); } },
    cloneNode() { return frameElement(this.src); }, replaceWith() {} };
}

// Плеер на серии 1 с нашим кадром; send — сообщение из окна кадра
function opened() {
  const listeners = [];
  const p = harness({}, {
    state: { autoNext: false, user: null, backendSources: [] },
    window: { addEventListener: (type, fn) => { if (type === "message") listeners.push(fn); } },
    realtime: { refreshWatching() {} },
    saveProgress() {}, getProgress: () => null, getWatch: () => null, ensureWatchEntry() {},
    parseEpDurationMin: () => 24,
  });
  last().Player.prototype._setupAutoNext.call(p);
  Object.assign(p, { episodes: [{ num: 1 }], currentEp: 0, _frameHost: "cdn.test", _playStartedAt: Date.now() - 60000,
    _iframeEl: frameElement(BASE + "#asoplay=old") });
  p._frameReload = bindFrameReload(p, { frameUrl: (src, extra) => p._frameReloadUrl(src, extra),
    probe: () => Promise.resolve(true) });
  const send = (frame, data) => {  // из окна кадра — через связь с кадром библиотеки (viaLink)
    viaLink(p, frame);
    listeners.forEach((fn) => fn({ source: frame.contentWindow, origin: "null", data }));
  };
  return { p, send };
}

test("app.js: our frame's request rebuilds the window with quality and speed after #; paused — seek without play",
  async () => {
    const { p, send } = opened();
    const old = p._iframeEl;
    send(old, { type: "asoplay:frame-ready", seek: true, keys: true, volumeKeys: true, recover: true });
    assert.deepEqual([p._seekKind, p._frameRecover], ["frame", true]);
    send(old, { type: "asoplay:frame-reload", time: 754, why: "retries", play: false, quality: "360p", rate: 1.5 });
    await flush();
    const fresh = p._iframeEl;
    assert.notEqual(fresh, old);
    assert.deepEqual([p._seekKind, p._frameRecover], [null, false]);
    const [base, hash] = fresh.src.split("#asoplay=");
    const handoff = JSON.parse(decodeURIComponent(hash));
    assert.deepEqual([base, handoff.quality, handoff.rate, typeof handoff.storage], [BASE, "360p", 1.5, "object"]);
    send(fresh, { type: "asoplay:frame-ready", seek: true, recover: true });
    assert.deepEqual(plain(fresh.contentWindow.posted), [{ type: "asoplay:seek", time: 754 }]);
  });

test("app.js: a frame that played gets seek and play; «Продолжить с» still sends both", async () => {
  const { p, send } = opened();
  send(p._iframeEl, { type: "asoplay:frame-ready", seek: true, recover: true });
  send(p._iframeEl, { type: "asoplay:frame-reload", time: 300, why: "source", play: true, quality: "720p", rate: 1 });
  await flush();
  const fresh = p._iframeEl;
  send(fresh, { type: "asoplay:frame-ready", seek: true, recover: true });
  assert.deepEqual(plain(fresh.contentWindow.posted), [{ type: "asoplay:seek", time: 300 }, { type: "asoplay:play" }]);
  fresh.contentWindow.posted.length = 0;
  p._resumePlay(120);
  assert.deepEqual(plain(fresh.contentWindow.posted), [{ type: "asoplay:seek", time: 120 }, { type: "asoplay:play" }]);
});
