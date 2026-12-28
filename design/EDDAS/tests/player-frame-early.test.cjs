/*
 * Кадр плеера: ▶ нажали раньше, чем пришёл скрипт кадра. Разметка кадра приходит по сети раньше его скрипта (~47 КБ в
 * конце документа), ▶ уже видна, обработчиков ещё нет: клик терялся, видео стояло на 0:00 (VK 37589 на проде 15.12; на
 * стенде — CVH со скриптом кадра позже разметки). Клик ловит короткий скрипт в начале body frame.html, скрипт кадра
 * пускает показ сам — после своего load(), иначе тот оборвал бы обещанный показ.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { frame } = require("./player-frame-harness.cjs");

test("▶ pressed before the frame script came: the frame plays after its load(), the early listener is gone", () => {
  const f = frame({ early: true });
  const doc = f.ctx.document;
  // play() до load() load() бы и оборвал: видео стояло бы на паузе
  assert.deepEqual([f.video.loads, f.video.paused, f.start.classList.contains("hidden")], [1, false, true]);
  assert.ok(f.posted.some((m) => m.key === "kodik_player_play"), "the page hears the play");
  assert.ok(!(doc.handlers.click || []).includes(doc.avEarly), "the early listener is removed");
  f.meta();
  f.video.fire("canplay");
  assert.deepEqual([f.video.paused, f.start.classList.contains("hidden")], [false, true], "the stream came: plays");
});

test("no early click: the frame waits for ▶ as before", () => {
  const f = frame();
  assert.deepEqual([f.video.loads, f.video.paused], [1, true]);
  assert.ok(!f.posted.some((m) => m.key === "kodik_player_play"));
});

test("frame.html catches the click before the video and ▶ exist, under the mark the frame script reads", () => {
  const dir = join(__dirname, "..", "player");
  const html = readFileSync(join(dir, "frame.html"), "utf8"), page = readFileSync(join(dir, "frame", "05-page.js"), "utf8");
  const body = html.indexOf("<body>"), catcher = html.indexOf('setAttribute("data-av-early-play","1")');
  assert.ok(body > 0 && catcher > body, "the catcher is in body");
  assert.ok(catcher < html.indexOf("<video") && catcher < html.indexOf('id="av-start"'), "before the video and ▶");
  assert.ok(html.includes('document.addEventListener("click",document.avEarly,true)'));
  assert.ok(page.includes('getAttribute("data-av-early-play") === "1"') && page.includes("document.avEarly"));
});
