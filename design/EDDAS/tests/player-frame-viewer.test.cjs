/*
 * Наш кадр плеера, показ после сбоя: зритель (design/EDDAS/player/frame/02-controls.js, 02-events.js, 04-recover.js,
 * 05-page.js). Пауза зрителя — и во время плашки, и до сбоя — остаётся паузой, странице — play: false; ▶ во время
 * плашки пускает только после возврата позиции; ▶ скрыта, пока показ возвращается; полоса показывает точку возврата;
 * перемотка ползунком, стрелками и страницей во время плашки и после отказа — точка возврата, и до метаданных нового
 * кадра тоже; качество во время восстановления; качество и скорость из #asoplay.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SOURCES, frame } = require("./player-frame-harness.cjs");

const NO = { type: "asoplay:frame-reload-no" };
const shown = (f) => !f.start.classList.contains("hidden");

test("the viewer's pause during the plate stays a pause; ▶ then plays only once the position is back", () => {
  const f = frame();
  f.playAt(100);
  f.fail(2);
  assert.deepEqual([f.body.classList.contains("playing"), shown(f)], [true, false], "the wish shows, ▶ does not");
  f.video.fire("canplay");
  assert.equal(shown(f), false, "▶ stays hidden while restoring");
  f.toggle();
  assert.equal(f.body.classList.contains("playing"), false);
  f.run(1000);
  f.tick(1000);
  assert.equal(f.els["av-time"].textContent, "1:40 / 24:00", "the bar shows the return point, not the 0 of load()");
  f.meta();
  assert.deepEqual([f.video.currentTime, f.video.paused, shown(f), f.plate.hidden], [100, true, true, true]);
  const g = frame();
  g.playAt(100);
  g.fail(2);
  g.toggle();
  g.toggle();  // передумал: снова ▶
  assert.deepEqual([g.video.paused, g.body.classList.contains("playing")], [true, true],
    "the wish is back, but no play before the position is");
  g.run(1000);
  g.meta();
  assert.deepEqual([g.video.currentTime, g.video.paused], [100, false]);
});

test("a pause before the failure stays a pause, and the page hears play: false", () => {
  const f = frame();
  f.playAt(100);
  f.toggle();
  f.fail(2);
  f.run(1000);
  f.meta();
  assert.deepEqual([f.video.paused, shown(f)], [true, true]);
  const g = frame();
  g.playAt(50);
  g.toggle();
  g.fail(4);
  assert.equal(g.reloads()[0].play, false);
});

test("a seek during the plate, after a refusal or from the page while restoring becomes the return point", () => {
  const f = frame();
  f.playAt(150);
  f.fail(2);
  f.bar(400 / 1440);  // ползунок во время плашки
  f.run(1000);
  f.meta();
  assert.equal(Math.round(f.video.currentTime), 400);
  const g = frame();
  g.playAt(150);
  g.fail(2);
  g.run(1000);
  g.fail(4);
  g.fromPage(NO);
  g.bar(500 / 1440);  // метаданных нет — полоса меряет последней известной длительностью
  g.tick(1000);
  assert.equal(g.els["av-time"].textContent, "8:19 / 24:00");
  g.els["av-seek"].fire("pointermove", { pointerType: "mouse", clientX: 258 });
  assert.equal(g.els["av-tip"].hidden, false, "the time tip works without metadata too");
  g.start.fire("click");
  g.meta();
  assert.deepEqual([Math.round(g.video.currentTime), g.video.paused], [500, false]);
  const h = frame();
  h.playAt(150);
  h.fail(2);
  h.run(1000);
  h.fromPage({ type: "asoplay:seek", time: 754 });  // минута из чата, пока источник грузится заново
  h.fromPage({ type: "asoplay:key", key: "ArrowRight" });  // и стрелка со страницы
  h.meta();
  assert.equal(h.video.currentTime, 759);
  const k = frame();
  k.playAt(150);
  k.fail(2);
  k.run(1000);
  k.fromPage({ type: "asoplay:key", key: "ArrowRight" });  // стрелка от точки возврата, не от 0 после load()
  k.meta();
  assert.equal(k.video.currentTime, 155);
});

test("a new frame seeked by the page before its metadata asks with that second if its source fails", () => {
  const f = frame();
  f.fromPage({ type: "asoplay:seek", time: 754 });  // «Продолжить» или пересоздание: seeking нет
  f.fail(4);
  assert.deepEqual(f.reloads().map((m) => m.time), [754]);
});

test("a quality picked while the show is being restored loads at once from the same position", () => {
  const f = frame();
  f.playAt(321);
  f.fail(2);
  f.pick(1);
  assert.deepEqual([f.video.src, f.pending()], [SOURCES[1].url, []]);
  f.meta();
  assert.deepEqual([f.video.currentTime, f.video.paused, f.plate.hidden], [321, false, true]);
});

test("a frame rebuilt by the page takes the quality by its label and the speed from #asoplay", () => {
  const hash = (extra) => "#asoplay=" + encodeURIComponent(JSON.stringify({ volume: 0.4, muted: false, ...extra }));
  const f = frame({ hash: hash({ quality: "360p", rate: 1.5 }) });
  assert.deepEqual([f.video.src, f.video.playbackRate, f.video.defaultPlaybackRate], [SOURCES[1].url, 1.5, 1.5]);
  const g = frame({ hash: hash({ quality: "4K", rate: 9 }) });
  assert.deepEqual([g.video.src, g.video.playbackRate], ["", 1], "an unknown label and a wild speed are ignored");
});
