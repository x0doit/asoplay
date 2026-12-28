/*
 * Наш кадр плеера, отказ страницы (design/EDDAS/player/frame/05-page.js): «Видео не загрузилось» — на плашке над ▶, а
 * не заметкой поверх неё; ▶ в панели, клик по видео и «Продолжить» — заново с позиции, попытки и разбор сначала; время
 * странице после отказа не идёт; до отказа ▶ — просто ▶; отказ — только от окна страницы с нашим адресом; молчание
 * страницы 10 с — тоже отказ, а смена качества, пока страница решает, его отменяет.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ORIGIN, frame } = require("./player-frame-harness.cjs");

const NO = { type: "asoplay:frame-reload-no" };
const shown = (f) => !f.start.classList.contains("hidden");
const refused = (f) => [f.plate.hidden, f.plate.textContent, shown(f), f.start.getAttribute("aria-label")];

test("after a refusal the message is on the plate above ▶; ▶ in the panel, the video or «Продолжить» restore", () => {
  for (const how of ["start", "toggle", "video"]) {
    const f = frame();
    f.playAt(300);
    f.fail(4);
    f.fromPage(NO);
    assert.deepEqual(refused(f), [false, "Видео не загрузилось", true, "Продолжить"], how);
    assert.equal(f.els["av-note"].hidden, true, "the note would cover ▶");
    f.posted.length = 0;
    f.tick(3000);
    assert.deepEqual(f.times(), [], "a failed source is no zero for the page");
    const loads = f.video.loads;
    if (how === "start") f.start.fire("click");
    else if (how === "toggle") f.toggle();
    else f.video.fire("click");
    assert.deepEqual([f.video.loads, f.plate.textContent, f.start.getAttribute("aria-label"), shown(f)],
      [loads + 1, "Восстанавливаем видео…", "Смотреть", false], how);
    f.meta();
    assert.deepEqual([f.video.currentTime, f.video.paused, f.plate.hidden], [300, false, true], how);
  }
});

test("«Продолжить» starts the attempts and the decode retry over; before a refusal ▶ is just ▶", () => {
  const f = frame();
  f.playAt(300);
  for (const ms of [1000, 3000, 6000]) {
    f.fail(2);
    f.run(ms);
    f.meta();
  }
  f.fail(2);
  f.fromPage(NO);
  f.start.fire("click");
  f.meta();
  f.fail(2);
  assert.deepEqual(f.pending(), [1000]);
  const g = frame();
  g.playAt(200);
  g.fail(3);
  g.run(1000);
  g.meta();
  g.fail(3);  // второй разбор — просьба странице
  g.fromPage(NO);
  g.start.fire("click");
  g.meta();
  g.fail(3);
  assert.deepEqual(g.pending(), [1000], "the decode retry is there again");
  const h = frame();
  h.playAt(100);
  h.start.fire("click");
  assert.deepEqual([h.video.loads, h.plate.hidden], [1, true]);
});

test("a refusal counts only from the page window at our address", () => {
  const f = frame();
  f.playAt(100);
  f.fail(4);
  f.fromPage(NO, "https://evil.test");
  f.fromPage(NO, ORIGIN, { postMessage() {} });  // другое окно с нашим адресом
  assert.equal(f.plate.textContent, "Восстанавливаем видео…");
  f.fromPage(NO);
  assert.equal(f.plate.textContent, "Видео не загрузилось");
});

test("ten seconds of silence from the page is a refusal; a quality picked meanwhile cancels it", () => {
  const f = frame();
  f.playAt(200);
  f.fail(4);
  f.run(10000);
  assert.deepEqual(refused(f), [false, "Видео не загрузилось", true, "Продолжить"]);
  const g = frame();
  g.playAt(200);
  g.fail(4);
  g.pick(1);  // зритель сменил качество, пока страница решала
  g.meta();
  g.run(10000);
  assert.deepEqual([g.plate.hidden, g.video.paused, g.video.currentTime], [true, false, 200]);
});
