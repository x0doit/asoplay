/*
 * Наш кадр плеера (design/EDDAS/player/frame*): время над полосой при наведении и перетаскивании, время словами для
 * чтецов экрана, громкость стрелками ↑ и ↓ (шаг 5 %, пределы, включение звука, показ уровня, исключения). Скрипт кадра
 * собирается из частей так же, как его собирает core/modules/player/frame.py, и выполняется на подделанных DOM и video.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const DIR = join(__dirname, "..", "player", "frame");
const PARTS = ["01-player.js", "02-controls.js", "03-tip.js", "04-recover.js", "05-page.js"];
const ORIGIN = "https://asoplay.test";
// Часть кадра без шапки с автором, как _text() в core/modules/player/frame.py
const part = (name) => {
  const raw = readFileSync(join(DIR, name), "utf8");
  return raw.slice(raw.indexOf("*/\n") + 3);
};
const SCRIPT = PARTS.map(part).join("").replace("@@safe_id@@", "av-test-video")
  .replace("@@sources_json@@", "[]").replace("@@page_origins@@", JSON.stringify([ORIGIN]))
  .replace("@@hls_only@@", "false");

/** Подделка элемента: классы, атрибуты, обработчики, размеры. */
function element(id, extra = {}) {
  const classes = new Set(), attrs = {}, handlers = {};
  return Object.assign({
    id, hidden: false, value: "", textContent: "", innerHTML: "", style: {}, offsetWidth: 40, hover: false,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on = !classes.has(c)) => (on ? classes.add(c) : classes.delete(c), on) },
    setAttribute: (k, v) => { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
    removeAttribute: (k) => { delete attrs[k]; },
    addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); },
    fire(type, event = {}) { (handlers[type] || []).forEach((fn) => fn({ target: this, ...event })); },
    getBoundingClientRect: () => ({ left: 100, width: 516, top: 300, right: 616 }),
    matches(sel) { return sel === ":hover" ? this.hover : false; }, contains: () => false, appendChild() {}, focus() {},
  }, extra);
}

/** Кадр на подделках: элементы, видео, document с обработчиками, сообщения странице. */
function frame() {
  const els = {};
  const doc = {
    handlers: {}, body: element("body"), documentElement: element("html"), fullscreenElement: null,
    getElementById: (id) => (els[id] ||= element(id)), createElement: (tag) => element(tag),
    addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); },
  };
  const video = element("av-test-video", {
    paused: true, ended: false, currentTime: 0, duration: NaN, _volume: 1, _muted: false, canPlayType: () => "maybe",
    load() {}, pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); },
  });
  // Как у настоящего video: смена громкости или звука — событие volumechange
  Object.defineProperties(video, {
    volume: { get() { return this._volume; }, set(v) { this._volume = v; this.fire("volumechange"); } },
    muted: { get() { return this._muted; }, set(v) { this._muted = v; this.fire("volumechange"); } },
  });
  els["av-test-video"] = video;
  const posted = [], timers = [], winHandlers = {};
  const ctx = {
    document: doc, location: { hash: "" }, innerWidth: 800, innerHeight: 450, screen: { width: 1920, height: 1080 },
    parent: { postMessage: (m) => posted.push(m) }, requestAnimationFrame: () => 0, setInterval: () => 0,
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout: () => {}, console,
    performance: { now: () => 0 }, navigator: { onLine: true },
    addEventListener: (type, fn) => { (winHandlers[type] ||= []).push(fn); } };
  ctx.window = ctx;
  vm.runInNewContext(SCRIPT, ctx);
  const key = (k, mods = {}, target = doc.body) => {
    let prevented = false;
    doc.handlers.keydown.forEach((fn) => fn({ key: k, target, preventDefault: () => { prevented = true; }, ...mods }));
    return prevented;
  };
  const message = (data, origin = ORIGIN) => winHandlers.message.forEach((fn) => fn({ data, origin, source: ctx.parent }));
  return { ctx, els, doc, video, posted, timers, key, message,
    seek: els["av-seek"], tip: els["av-tip"], level: els["av-level"] };
}

test("the bar shows the time under the mouse: minute 16 of a 20-minute episode, clamped at both ends", () => {
  const f = frame();
  f.video.duration = 1200;
  // Дорожка 516 px с ползунком 16: середина ползунка ходит от 108 до 608, доля 0,8 — на 508 px
  f.seek.fire("pointermove", { pointerType: "mouse", clientX: 508 });
  assert.equal(f.tip.hidden, false);
  assert.equal(f.tip.textContent, "16:00");
  f.seek.fire("pointermove", { pointerType: "mouse", clientX: 20 });
  assert.equal(f.tip.textContent, "0:00");
  f.ctx.innerWidth = 620;  // узкий кадр: конец полосы у самого края
  f.seek.fire("pointermove", { pointerType: "mouse", clientX: 900 });
  assert.equal(f.tip.textContent, "20:00");
  assert.equal(f.tip.style.left, `${620 - 20 - 4}px`, "the tip stays inside the frame at the right edge");
  // Полоса у самого левого края кадра
  f.seek.getBoundingClientRect = () => ({ left: 0, width: 516, top: 300, right: 516 });
  f.seek.fire("pointermove", { pointerType: "mouse", clientX: 0 });
  assert.equal(f.tip.style.left, `${20 + 4}px`, "and at the left edge");
  f.seek.fire("pointerleave");
  assert.equal(f.tip.hidden, true);
});

test("hours read h:mm:ss; no tip without a known duration (NaN, live)", () => {
  const f = frame();
  f.video.duration = 2 * 3600;
  f.seek.fire("pointermove", { pointerType: "mouse", clientX: 108 + 0.503 * 500 });
  assert.equal(f.tip.textContent, "1:00:21", "503/1000 of two hours: where a press lands");
  for (const duration of [NaN, Infinity, 0]) {
    f.video.duration = duration;
    f.seek.fire("pointermove", { pointerType: "mouse", clientX: 300 });
    assert.equal(f.tip.hidden, true, String(duration));
  }
});

test("at screen scale 125 % and 150 % the tip shows where Chrome put a press at that fractional point", () => {
  // Замер в Chrome 25.11: полоса 326 px от x 80, серия 1560.128 с, мышь шагом настоящей (0,8 и 0,667 px). clientX
  // берётся как есть: округлённый или без дроби показал бы на 2–5 с мимо места нажатия
  const f = frame();
  f.video.duration = 1560.128;
  f.seek.getBoundingClientRect = () => ({ left: 80, width: 326, top: 300, right: 406 });
  const measured = [[96.6, "0:43"], [152.6, "5:24"], [276.6, "15:48"], [289.4, "16:54"],  // 125 %
    [90.3333, "0:12"], [115.6667, "2:18"], [276.3333, "15:48"], [301.6667, "17:54"]];  // 150 %
  for (const [clientX, landed] of measured) {
    f.seek.fire("pointermove", { pointerType: "mouse", clientX });
    assert.equal(f.tip.textContent, landed, String(clientX));
  }
});

test("while the thumb is dragged (mouse or finger) the tip shows its time and leaves with the finger", () => {
  const f = frame();
  f.video.duration = 1200;
  f.seek.fire("pointerdown", { pointerType: "touch" });
  f.seek.value = "250";
  f.seek.fire("input");
  assert.equal(f.tip.textContent, "5:00");
  f.seek.fire("pointermove", { pointerType: "touch", clientX: 600 });
  assert.equal(f.tip.textContent, "5:00", "a dragged thumb shows its own time, not the finger's");
  f.seek.fire("pointerup", { pointerType: "touch" });
  assert.equal(f.tip.hidden, true);
});

test("the bar speaks the time in words", () => {
  const f = frame();
  f.video.duration = 1200;
  f.video.currentTime = 275;
  f.video.fire("timeupdate");
  assert.equal(f.seek.getAttribute("aria-valuetext"), "4 минуты 35 секунд из 20 минут");
  f.video.duration = 3721;
  f.video.currentTime = 61;
  f.video.fire("timeupdate");
  assert.equal(f.seek.getAttribute("aria-valuetext"), "1 минута 1 секунда из 1 час 2 минуты 1 секунда");
});

test("↑ and ↓ step the volume by 5 %, stop at 0 and 100 %, ↑ unmutes; the level shows for a second", () => {
  const f = frame();
  f.video.volume = 0.5;
  assert.equal(f.key("ArrowUp"), true);
  assert.equal(f.video.volume, 0.55);
  assert.equal(f.level.hidden, false);
  assert.equal(f.level.textContent, "Громкость 55 %");
  assert.equal(f.els["av-volume-range"].value, "55", "the frame's volume slider shows the new value");
  f.timers.filter((t) => t.ms === 1000).at(-1).fn();
  assert.equal(f.level.hidden, true);
  f.video.volume = 1;
  f.key("ArrowUp");
  assert.equal(f.video.volume, 1);
  f.video.volume = 0.05;
  f.key("ArrowDown");
  assert.deepEqual([f.video.volume, f.video.muted, f.level.textContent], [0, true, "Звук выключен"]);
  f.key("ArrowDown");
  assert.deepEqual([f.video.volume, f.video.muted], [0, true]);
  f.video.volume = 0.7;
  f.video.muted = true;
  f.key("ArrowUp");
  assert.deepEqual([f.video.volume, f.video.muted], [0.05, false], "up from muted turns the sound on at 5 %");
  const saved = f.posted.filter((m) => m.key === "kodik_player_volume_change").at(-1);
  assert.deepEqual({ ...saved.value }, { volume: 0.05, muted: false }, "the page saves it as before");
});

test("arrows with Ctrl, Alt or Meta, with the quality menu open or on the volume slider stay with the browser", () => {
  const f = frame();
  f.video.volume = 0.5;
  for (const mods of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
    assert.equal(f.key("ArrowUp", mods), false);
  }
  assert.equal(f.key("ArrowDown", {}, f.els["av-volume-range"]), false, "the volume slider keeps its own arrows");
  f.els["av-quality-wrap"].classList.add("open");
  assert.equal(f.key("ArrowUp"), false);
  assert.equal(f.video.volume, 0.5);
});

test("the page passes ↑ and ↓ as asoplay:key; another origin is ignored; the frame says it takes them", () => {
  const f = frame();
  f.video.volume = 0.5;
  f.message({ type: "asoplay:key", key: "ArrowDown" });
  assert.equal(f.video.volume, 0.45);
  f.message({ type: "asoplay:key", key: "ArrowDown" }, "https://evil.test");
  assert.equal(f.video.volume, 0.45);
  const ready = f.posted.find((m) => m.type === "asoplay:frame-ready");
  assert.deepEqual({ ...ready },
    { type: "asoplay:frame-ready", seek: true, keys: true, volumeKeys: true, recover: true });
});
