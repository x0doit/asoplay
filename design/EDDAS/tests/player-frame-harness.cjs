/*
 * Песочница нашего кадра плеера для проверок показа после сбоя: скрипт кадра из частей player/frame в составе и
 * порядке кортежа frame_js из core/modules/player/frame.py (glued() — та же склейка для теста подсказки), в vm с
 * подменённым окном. Видео ведёт себя как в Chrome: load() — пауза без события, скорость по умолчанию, позиция 0 без
 * timeupdate (у Firefox — с timeupdate: frame({ firefox: true })), сброс ошибки и длительности; сбой — пауза, error и
 * сразу pause (если шло); перемотка до метаданных только запоминает точку, после — seeking и seeked.
 * frame({ hls: true }) — поток только HLS, своего HLS у браузера нет (canPlayType пустой), MSE есть: кадр берёт hls.js
 * (frame/04-hls.js), его скрипт — в head (scripts()), сам hls.js проверка подкладывает в ctx.Hls. frame({ direct,
 * sources }) — поток напрямую (frame/04-direct.js: direct_json и свои источники с proxy), Date.now — часы проверки.
 * frame({ ios: true }) — Safari на iPhone: громкость видео из страницы не меняется, всегда 1 (frame/03-phone.js).
 * Часы, таймеры (с отменой), сторож и сеть — вручную.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const DIR = join(__dirname, "..", "player", "frame");
const FRAME_PY = join(__dirname, "..", "..", "..", "core", "modules", "player", "frame.py");
const ORIGIN = "https://asoplay.test";
const SOURCES = [{ label: "720p", url: "/player/proxy?url=v720" }, { label: "360p", url: "/player/proxy?url=v360" }];
const HLS_SRC = "/player/hls.js?v=test";
const HIDE_MS = 4000;  // скрытие панели после пуска (часть 2) — к восстановлению не относится
const part = (name) => {
  const raw = readFileSync(join(DIR, name), "utf8");
  return raw.slice(raw.indexOf("*/\n") + 3);
};
/** Части кадра в составе и порядке сервера — кортеж frame_js из core/modules/player/frame.py, копия списка одна.
 *  Кортежа нет или в нём что-то кроме имён частей — ошибка, а не другой кадр. */
function frameParts() {
  const tuple = /frame_js=\(([^)]*)\)/.exec(readFileSync(FRAME_PY, "utf8"));
  const names = tuple ? [...tuple[1].matchAll(/"frame\/(0\d-[\w-]+\.js)"/g)].map((m) => m[1]) : [];
  if (!names.length || tuple[1].replace(/"frame\/0\d-[\w-]+\.js"/g, "").replace(/[\s,]/g, "")) {
    throw new Error("core/modules/player/frame.py: frame_js — не кортеж имён частей кадра");
  }
  return names;
}
/** Скрипт кадра до подстановок: части без шапок с автором, склеенные, как _text() в frame.py. */
const glued = () => frameParts().map(part).join("");
/** Скрипт кадра с подстановками; hls — поток только HLS (hls_only), direct — поток напрямую (direct_json). */
const script = (hls, direct = null, sources = SOURCES) => glued().replace("@@safe_id@@", "av-test-video")
  .replace("@@sources_json@@", JSON.stringify(sources)).replace("@@page_origins@@", JSON.stringify([ORIGIN]))
  .replace("@@hls_only@@", String(hls)).replace("@@hls_src@@", JSON.stringify(HLS_SRC))
  .replace("@@direct_json@@", JSON.stringify(direct));
const SCRIPT = script(false), HLS_SCRIPT = script(true);

/** Подделка элемента: классы, атрибуты, обработчики (с отпиской). */
function element(id, extra = {}) {
  const classes = new Set(), attrs = {}, handlers = {};
  return Object.assign({
    id, hidden: false, value: "", textContent: "", innerHTML: "", style: {}, offsetWidth: 40, handlers,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on = !classes.has(c)) => (on ? classes.add(c) : classes.delete(c), on) },
    setAttribute: (k, v) => { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
    removeAttribute: (k) => { delete attrs[k]; },
    addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); },
    removeEventListener: (type, fn) => { handlers[type] = (handlers[type] || []).filter((h) => h !== fn); },
    fire(type, event = {}) { [...(handlers[type] || [])].forEach((fn) => fn({ target: this, ...event })); },
    getBoundingClientRect: () => ({ left: 0, width: 500, top: 300, right: 500 }),
    matches: () => false, contains: () => false, appendChild() {}, focus() {},
  }, extra);
}

/** Видео кадра — как в Chrome (firefox: load() ещё и шлёт timeupdate с 0; hls: своего HLS нет). */
function videoElement(firefox, hls) {
  const video = element("av-test-video", { paused: true, ended: false, seeking: false, duration: NaN, volume: 0.4,
    muted: false, playbackRate: 1, defaultPlaybackRate: 1, error: null, src: "", loads: 0, _t: 0, meta: false,
    canPlayType: () => (hls ? "" : "maybe"),
    load() {
      const moved = this._t !== 0;
      Object.assign(this, { loads: this.loads + 1, paused: true, playbackRate: this.defaultPlaybackRate, error: null,
        meta: false, duration: NaN, _t: 0 });
      if (firefox && moved) this.fire("timeupdate");
    },
    pause() {
      if (this.paused) return;
      this.paused = true;
      this.fire("pause");
    },
    play() { this.paused = false; this.fire("play"); return Promise.resolve(); } });
  Object.defineProperty(video, "readyState", { get() { return this.meta ? 4 : 0; } });
  Object.defineProperty(video, "currentTime", {
    get() { return this._t; },
    set(v) {
      this._t = v;
      if (!this.meta) return;  // до метаданных — только точка начала
      this.fire("seeking");
      this.fire("seeked");
    },
  });
  return video;
}

/** Запущенный кадр и ручки к нему: run(ms) — таймеры этой задержки, tick(ms) — часы вперёд и сторож, meta() —
 *  метаданные (24 минуты) пришли, playAt, fail(code), bar(доля) — ползунок зрителя, fromPage(data), pick(i) — качество
 *  из меню, toggle() — ▶/пауза в панели, speed(i) — скорость из меню, key(свойства) — клавиша в кадре; pending, times
 *  и reloads — что кадр ждёт и что написал странице.
 *  early — ▶ нажали раньше, чем пришёл скрипт кадра: слушатель и пометка, как их ставит frame.html. */
function frame({ firefox = false, hash = "", early = false, hls = false, direct = null, sources = SOURCES,
  ios = false } = {}) {
  const menuElement = (id) => {
    const menu = element(id, { buttons: [], appendChild(button) { this.buttons.push(button); } });
    Object.defineProperty(menu, "innerHTML", { get: () => "", set() { menu.buttons = []; } });
    return menu;
  };
  const menu = menuElement("av-quality-menu"), speeds = menuElement("av-speed-menu");
  const els = { "av-test-video": videoElement(firefox, hls), "av-quality-menu": menu, "av-speed-menu": speeds };
  for (const id of ["av-note", "av-tip", "av-level", "av-recover"]) els[id] = element(id, { hidden: true });
  const head = element("head", { scripts: [], appendChild(node) { this.scripts.push(node); } });
  const created = (tag) => {
    const node = element(tag);
    return ios && tag === "video" ? Object.defineProperty(node, "volume", { get: () => 1, set() {} }) : node;
  };
  const doc = { handlers: {}, body: element("body"), documentElement: element("html"), fullscreenElement: null, head,
    getElementById: (id) => (els[id] ||= element(id)), createElement: created,
    addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); },
    removeEventListener(type, fn) { this.handlers[type] = (this.handlers[type] || []).filter((h) => h !== fn); } };
  if (early) {
    doc.avEarly = () => {};
    doc.addEventListener("click", doc.avEarly);
    doc.documentElement.setAttribute("data-av-early-play", "1");
  }
  const video = els["av-test-video"];
  const posted = [], timers = [], intervals = [], win = {}, clock = { now: 1000 }, nav = { onLine: true };
  let lastId = 0;
  const ctx = { document: doc, location: { hash }, innerWidth: 800, innerHeight: 450, console,
    screen: { width: 1920, height: 1080 }, parent: { postMessage: (m) => posted.push(m) },
    requestAnimationFrame: () => 0, setInterval: (fn) => intervals.push(fn),
    setTimeout: (fn, ms) => { timers.push({ fn, ms, id: ++lastId }); return lastId; },
    clearTimeout: (id) => { const at = timers.findIndex((t) => t.id === id); if (at >= 0) timers.splice(at, 1); },
    performance: { now: () => clock.now }, navigator: nav,
    addEventListener: (type, fn, options) => {
      const list = (win[type] ||= []);
      const once = (event) => { list.splice(list.indexOf(once), 1); fn(event); };
      list.push(options && options.once ? once : fn);
    } };
  if (hls) ctx.MediaSource = { isTypeSupported: () => true };
  if (direct) ctx.Date = { now: () => clock.now };
  ctx.window = ctx;
  vm.runInNewContext(direct ? script(hls, direct, sources) : hls ? HLS_SCRIPT : SCRIPT, ctx);
  timers.length = 0;  // первый показ (showStart через 500 мс) не нужен
  const run = (ms) => timers.filter((t) => t.ms === ms).forEach((t) => {
    timers.splice(timers.indexOf(t), 1);
    t.fn();
  });
  const meta = () => {
    Object.assign(video, { meta: true, duration: 1440 });
    video.fire("durationchange");
    video.fire("loadedmetadata");
  };
  return { ctx, els, video, posted, win, clock, nav, run, meta,
    plate: els["av-recover"], start: els["av-start"], body: doc.body,
    tick: (ms) => { clock.now += ms; intervals.forEach((fn) => fn()); },
    playAt: (t) => { meta(); video.play(); video._t = t; video.fire("playing"); video.fire("timeupdate"); },
    fail: (code) => {
      const was = video.paused;
      Object.assign(video, { error: { code }, paused: true });
      video.fire("error");
      if (!was) video.fire("pause");  // у Chrome pause — только если видео шло
    },
    bar: (fraction) => {
      els["av-seek"].value = String(Math.round(fraction * 1000));
      els["av-seek"].fire("input");
    },
    fromPage: (data, origin = ORIGIN, source = ctx.parent) => win.message.forEach((fn) => fn({ data, origin, source })),
    online: () => [...(win.online || [])].forEach((fn) => fn({})),
    pick: (index) => menu.buttons[index].fire("click"),
    speed: (index) => speeds.buttons[index].fire("click"),
    key: (props) => (doc.handlers.keydown || [])
      .forEach((fn) => fn({ target: doc.body, preventDefault() {}, ...props })),
    scripts: () => head.scripts,
    toggle: () => els["av-toggle"].fire("click"),
    pending: () => timers.filter((t) => t.ms !== HIDE_MS).map((t) => t.ms),
    times: () => posted.filter((m) => m.key === "kodik_player_time_update").map((m) => m.value),
    reloads: () => posted.filter((m) => m.type === "asoplay:frame-reload") };
}

module.exports = { ORIGIN, SOURCES, HLS_SRC, frame, glued };
