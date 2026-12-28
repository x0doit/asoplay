/*
 * Наш кадр плеера сдался (design/EDDAS/player/frame/05-page.js): вместе с «Видео не загрузилось» — странице
 * asoplay:frame-error с причиной load_failed и played (было ли видео до сбоя). По нему страница идёт к другой озвучке
 * (H2b); до отказа и при вернувшемся показе такого сообщения нет.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frame } = require("./player-frame-harness.cjs");

const NO = { type: "asoplay:frame-reload-no" };
// Сообщения кадра странице об ошибке — простыми объектами этой проверки (у кадра в песочнице свой Object)
const errors = (f) => f.posted.filter((m) => m && m.type === "asoplay:frame-error").map((m) => ({ ...m }));

test("a refusal after the video played tells the page load_failed with played: true", () => {
  const f = frame();
  f.playAt(300);
  f.fail(4);
  assert.deepEqual(errors(f), [], "no message while the page may still recreate the frame");
  f.fromPage(NO);
  assert.deepEqual(errors(f), [{ type: "asoplay:frame-error", reason: "load_failed", played: true }]);
  assert.equal(f.plate.textContent, "Видео не загрузилось");
});

test("a source that never played says played: false, also when the page stays silent for 10 s", () => {
  for (const how of ["refusal", "silence"]) {
    const f = frame();
    f.meta();
    f.fail(4);
    if (how === "refusal") f.fromPage(NO);
    else f.run(10000);
    assert.deepEqual(errors(f), [{ type: "asoplay:frame-error", reason: "load_failed", played: false }], how);
  }
});

test("a video that comes back by itself sends no error", () => {
  const f = frame();
  f.playAt(120);
  f.fail(4);
  f.playAt(121);
  f.run(10000);
  assert.deepEqual(errors(f), []);
});
