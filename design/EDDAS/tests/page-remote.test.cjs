/*
 * Кадр библиотеки AsoPlayer на странице (js/player/remote.js): по hello кадра — связь через AsoPlayer.connect (здесь —
 * поддельная), на ready — громкость, качество и скорость из #asoplay и frame-ready, события — сообщениями страницы
 * того же вида, что у Kodik и моста, сообщения страницы кадру — командами кадра, снимок — ответом того же вида;
 * заместитель окна — только после ответа кадра, для того же окна и адреса; «кадр готов» и просьбы пересоздать кадр
 * страница берёт только через связь.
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

const COMMANDS = ["seek", "setVolume", "setMuted", "setQuality", "setRate", "fullscreenState", "refuse", "serverDown",
  "serverUp", "press"];
const links = [];
// Сборка библиотеки — поддельная: связь помнит команды, события шлёт проверка (emit)
globalThis.__asoplayer = { connect(iframe) {
  const handlers = {}, sent = [];
  const link = { iframe, sent, destroyed: false, shot: null,
    on(name, fn) { handlers[name] = fn; },
    emit(name, data) { handlers[name](data); },
    play() { sent.push(["play"]); return Promise.resolve(); },
    snapshot() { return link.shot; },
    destroy() { link.destroyed = true; } };
  COMMANDS.forEach((name) => { link[name] = (...args) => sent.push([name, ...args]); });
  links.push(link);
  return link;
} };
// Загрузчик сборки (js/player/library.js) — подставка: модуль из data: свои импорты не разрешит
const LOADER = 'import { asoPlayer } from "./library.js";';
const text = readFileSync(join(__dirname, "../js/player/remote.js"), "utf8");
if (!text.includes(LOADER)) throw new Error("js/player/remote.js: no library loader import");
const source = text.replace(LOADER, "const asoPlayer = () => Promise.resolve(globalThis.__asoplayer);");
const remote = import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const HELLO = { asoplayer: 1, type: "event", name: "hello", session: "s1" };
const HANDOFF = { volume: 0.4, muted: true, storage: {}, quality: "720p", rate: 1.5 };
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Наш кадр в окне iframe и плеер, чей _onMessage помнит, что ему пришло */
function player(src = "https://asoplay.test/player/frame?url=x&p=1") {
  const iframe = { src, contentWindow: { postMessage() {} }, getBoundingClientRect: () => ({ left: 100, top: 50 }) };
  const heard = [];
  const p = { _iframeEl: iframe, destroyed: false, _onMessage(e) { heard.push(e); } };
  return { p, iframe, heard };
}

/** Плеер, связанный с кадром, который уже сказал ready */
async function linked(src, ready = { can: {} }) {
  const { remoteHello } = await remote;
  const made = player(src);
  remoteHello(made.p, made.iframe, HELLO);
  await flush();
  const link = links.at(-1);
  link.emit("ready", ready);
  return { ...made, link };
}

test("hello links the frame; ready gives the handoff and frame-ready; events come as page messages", async () => {
  const { remoteHello, frameWindow } = await remote;
  const { p, iframe, heard } = player(`https://asoplay.test/seria/1/abc/720p?p=1#asoplay=${
    encodeURIComponent(JSON.stringify(HANDOFF))}`);
  assert.equal(remoteHello(p, iframe, { type: "asoplay:frame-ready", seek: true }), false);  // не hello — не здесь
  assert.equal(remoteHello(p, iframe, HELLO), true);
  await flush();
  const link = links.at(-1);
  // связь — с этим окном; кадр ещё не ответил через порт — окно для страницы прежнее
  assert.deepEqual([link.iframe === iframe, frameWindow(p) === iframe.contentWindow], [true, true]);
  link.emit("ready", { can: { seek: true, keys: true, volumeKeys: true, recover: true, pip: false, snapshot: true },
    hostData: { marks: { opening: [10, 90], skips: [] } } });
  assert.deepEqual(link.sent, [["setVolume", 0.4], ["setMuted", true], ["setQuality", "720p"], ["setRate", 1.5]]);
  const shim = frameWindow(p);
  assert.notEqual(shim, iframe.contentWindow);
  link.emit("timeupdate", { time: 12, duration: 1400 });
  link.emit("contextmenu", { x: 130, y: 80 });  // в координатах страницы; разбор меню ждёт координаты кадра
  link.emit("refresh", { reason: "source", time: 300, play: true, quality: "720p", rate: 1 });
  link.emit("failed", { reason: "load_failed", played: false });
  assert.deepEqual(heard.map((e) => [e.source === shim, e.data]), [
    [true, { type: "asoplay:frame-ready", seek: true, keys: true, volumeKeys: true, recover: true,
      marks: { opening: [10, 90], skips: [] } }],
    [true, { key: "kodik_player_duration_update", value: 1400 }],
    [true, { key: "kodik_player_time_update", value: 12 }],
    [true, { type: "asoplay:player-context-menu", x: 30, y: 30 }],
    [true, { type: "asoplay:frame-reload", time: 300, why: "source", play: true, quality: "720p", rate: 1 }],
    [true, { type: "asoplay:frame-error", reason: "load_failed", played: false }],
  ]);
  assert.equal(remoteHello(p, iframe, HELLO), true);  // hello того же документа: связь та же
  await flush();
  assert.equal(links.at(-1), link);
});

test("the page's messages become frame commands; a snapshot answers in the same form", async () => {
  const { frameWindow } = await remote;
  const { p, link, heard } = await linked();
  assert.deepEqual([link.sent, heard.length], [[], 1]);  // без #asoplay кадру нечего передать
  const shim = frameWindow(p);
  shim.postMessage({ type: "asoplay:seek", time: 754 }, "*");
  shim.postMessage({ type: "asoplay:play" }, "*");
  shim.postMessage({ type: "asoplay:fullscreen-state", on: true, own: false }, "*");
  shim.postMessage({ type: "asoplay:key", key: "Space" }, "*");
  shim.postMessage({ type: "asoplay:frame-reload-no" }, "*");
  shim.postMessage({ key: "kodik_player_api", value: { method: "play" } }, "*");  // API Kodik — не этому кадру
  assert.deepEqual(link.sent, [["seek", 754], ["play"], ["fullscreenState", { on: true, failed: false, own: false }],
    ["press", "Space"], ["refuse"]]);
  for (const shot of [Promise.resolve({ dataUrl: "data:image/png;base64,AA", width: 2, height: 1, time: 5 }),
    Promise.reject(Object.assign(new Error("Кадр еще не готов"), { code: "not_ready" })),
    Promise.reject(new DOMException("AsoPlayer: the frame was reloaded", "AbortError"))]) {
    link.shot = shot;
    shim.postMessage({ type: "asoplay:capture-screenshot" }, "*");
  }
  await flush();
  assert.deepEqual(heard.slice(1).map((e) => e.data), [
    { dataUrl: "data:image/png;base64,AA", width: 2, height: 1, time: 5, type: "asoplay:screenshot" },
    { type: "asoplay:screenshot-error", message: "Кадр еще не готов" },
    { type: "asoplay:screenshot-error", message: "" },  // связь оборвалась — «Скриншот недоступен» страницы
  ]);
});

test("another address or window takes the stand-in away; dropRemote and the next hello close the link", async () => {
  const { remoteHello, frameWindow, dropRemote } = await remote;
  const { p, iframe, link } = await linked();
  iframe.src = "https://asoplay.test/player/frame?url=y&p=1";  // другой адрес в том же окне
  assert.equal(frameWindow(p), iframe.contentWindow);
  dropRemote(p);
  assert.equal(link.destroyed, true);
  link.emit("timeupdate", { time: 5, duration: 1400 });  // поздние события снятой связи — мимо
  remoteHello(p, iframe, HELLO);
  await flush();
  const second = links.at(-1), fresh = player().iframe;
  p._iframeEl = fresh;  // новое окно кадра (пересоздание по его просьбе)
  assert.equal(frameWindow(p), fresh.contentWindow);
  remoteHello(p, fresh, HELLO);
  await flush();
  assert.deepEqual([second.destroyed, links.at(-1).iframe === fresh], [true, true]);
});

test("frame-ready and the reload requests count only through the link, not from a frame window", async () => {
  const { frameWindow, strayFrameMessage } = await remote;
  const { p, iframe } = await linked();
  const stray = (source, data) => strayFrameMessage(p, { source, data });
  const win = iframe.contentWindow;
  assert.deepEqual([stray(frameWindow(p), { type: "asoplay:frame-ready" }), stray(win, { type: "asoplay:frame-ready" }),
    stray(win, { type: "asoplay:frame-reload", time: 1 }), stray(win, { key: "kodik_player_time_update", value: 3 }),
    stray(win, { type: "asoplay:frame-error", reason: "not_found" })], [false, true, true, false, false]);
  const kodik = player("https://asoplay.test/seria/1/abc/720p?p=1");  // Kodik: hello нет — связи нет
  assert.equal(strayFrameMessage(kodik.p, { source: kodik.iframe.contentWindow,
    data: { type: "asoplay:frame-ready", seek: true } }), true);
});
