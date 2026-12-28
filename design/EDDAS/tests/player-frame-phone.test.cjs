/*
 * Наш кадр плеера на телефоне (design/EDDAS/player/frame/03-phone.js) и свой экран страницы на iPhone
 * (js/shared/screen.js, js/player/frame-messages.js): тап — панель, двойной тап у края — 10 с, посередине — без
 * перемотки; карточка плеера встаёт своим экраном, кадр на нём показывает «Плеер iPhone» и «Свернуть», ползунка
 * громкости на iPhone нет; в карточке не наш кадр или окно, где ждать нечего, — свой экран снимается сам
 * (js/player/frame.js).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frame } = require("./player-frame-harness.cjs");
const { browserModule, harness } = require("./player-harness.cjs");

const plain = (x) => JSON.parse(JSON.stringify(x));  // объекты из песочницы плеера — с её прототипами
const hidden = (f) => f.body.classList.contains("controls-hidden");
// Палец по видео в x (кадр 800 px шириной) в at мс по часам кадра
const tap = (f, x, at) => {
  f.clock.now = at;
  f.video.fire("pointerdown", { pointerType: "touch", clientX: x, clientY: 200 });
  f.video.fire("pointerup", { pointerType: "touch", clientX: x, clientY: 200 });
};

// Страница на iPhone: у блоков нет полного экрана, экран сенсорный; свой экран — настоящий js/shared/screen.js
function iphonePage() {
  const node = () => {
    const classes = new Set();
    return { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle() {} }, querySelector: () => null, appendChild() {} };
  };
  const card = node(), html = node(), other = node(), posted = [], timers = [];
  const doc = { documentElement: html, fullscreenElement: null, addEventListener() {}, removeEventListener() {},
    dispatchEvent: () => true };
  const screen = browserModule("js/shared/screen.js", { document: doc, Event,
    window: { matchMedia: () => ({ matches: true }) } });
  const p = harness({}, { ...screen, $: (selector) => (selector === "#avPlayerCard" ? card : other),
    setTimeout: (fn) => timers.push(fn) });
  p._iframeEl = { contentWindow: { postMessage: (m) => posted.push(plain(m)) } };
  return { card, html, p, posted, timers };
}

test("a tap shows and hides the panel; a double tap at an edge seeks 10 s and keeps the panel; the middle never seeks",
  () => {
    const f = frame();
    f.playAt(600);
    f.run(4000);
    assert.equal(hidden(f), true);
    tap(f, 400, 10000);
    assert.equal(hidden(f), false);
    f.video.fire("click");  // щелчок, который браузер шлёт вслед за тапом, — не пауза
    assert.equal(f.video.paused, false);
    tap(f, 400, 11000);
    assert.equal(hidden(f), true);
    const ripple = f.els["av-ripple"];
    tap(f, 700, 20000);
    tap(f, 700, 20200);
    assert.deepEqual([f.video.currentTime, hidden(f), ripple.hidden, ripple.getAttribute("data-step")],
      [610, true, false, "+10 с"]);
    tap(f, 700, 20600);  // ещё тап у того же края, пока подсказка видна, — ещё 10 с
    assert.deepEqual([f.video.currentTime, ripple.getAttribute("data-step")], [620, "+20 с"]);
    f.run(700);
    assert.equal(ripple.hidden, true);
    tap(f, 100, 30000);
    tap(f, 100, 30200);
    assert.deepEqual([f.video.currentTime, ripple.classList.contains("is-back"), ripple.getAttribute("data-step")],
      [610, true, "−10 с"]);
    tap(f, 400, 40000);
    tap(f, 400, 40200);
    assert.deepEqual([f.video.currentTime, hidden(f)], [610, true]);
    assert.equal(f.body.classList.contains("fixed-volume"), false);
  });

test("iPhone: the card goes on the page's own screen with «Плеер iPhone» and «Свернуть» in the frame, and folds back",
  () => {
    const { card, html, p, posted, timers } = iphonePage();
    const f = frame({ ios: true });
    let natives = 0;
    f.video.webkitEnterFullscreen = () => { natives += 1; };
    const press = () => f.els["av-fullscreen"].fire("click");
    const asked = () => f.posted.filter((m) => m.type === "asoplay:fullscreen").length;
    assert.equal(f.body.classList.contains("fixed-volume"), true);  // громкость — кнопками телефона
    press();  // страница со старым кодом о своём экране молчит: родной экран видео, как раньше
    assert.deepEqual([natives, asked()], [1, 0]);
    p._sendScreen();  // так страница отвечает на frame-ready кадра
    f.fromPage(posted.shift());
    press();
    assert.deepEqual([natives, asked()], [1, 1]);
    p._handleChatFrameMessage({ type: "asoplay:fullscreen" });
    assert.deepEqual([card.classList.contains("is-own-screen"), html.classList.contains("own-screen-open")],
      [true, true]);
    const raised = posted.shift();
    assert.deepEqual(raised, { type: "asoplay:fullscreen-state", on: true, failed: false, own: true });
    f.fromPage(raised);
    const shown = () => [f.body.classList.contains("own-screen"), f.els["av-native"].hidden,
      f.els["av-fullscreen"].getAttribute("aria-label")];
    assert.deepEqual(shown(), [true, false, "Свернуть"]);
    f.els["av-native"].fire("click");
    assert.equal(natives, 2);
    press();
    assert.equal(asked(), 2);
    p._handleChatFrameMessage({ type: "asoplay:fullscreen" });
    assert.deepEqual([card.classList.contains("is-own-screen"), html.classList.contains("own-screen-open")],
      [false, false]);
    f.fromPage(posted.shift());
    assert.deepEqual(shown(), [false, true, "Во весь экран"]);
    // Не наш кадр в карточке (от нового окна нет frame-ready: Kodik без своего плеера, кадр ошибки) или окно, где ждать
    // нечего, — свой экран снимается сам: «Свернуть» есть только в нашем кадре, системного выхода у своего экрана нет
    const open = () => p._handleChatFrameMessage({ type: "asoplay:fullscreen" });
    const settle = () => timers.splice(0).forEach((fn) => fn());  // загрузка документа кадра + READY_MS
    const on = () => card.classList.contains("is-own-screen");
    open();
    p._handleChatFrameMessage({ type: "asoplay:frame-ready", seek: true });
    p._guardOwnScreen();
    settle();
    const ours = on();
    p._iframeEl = { src: "https://kodik.example/seria/1/x/720p", contentWindow: { postMessage() {} } };
    p._guardOwnScreen();
    settle();
    const foreign = on();
    open();
    p.status("Озвучки не найдены", { done: true });
    assert.deepEqual([ours, foreign, on(), html.classList.contains("own-screen-open")], [true, false, false, false]);
  });
