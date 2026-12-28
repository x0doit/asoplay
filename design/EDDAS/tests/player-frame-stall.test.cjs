/*
 * Наш кадр плеера, зависание (сторож в design/EDDAS/player/frame/04-recover.js) на поддельных часах: зритель хочет
 * показ, а позиция 15 с не идёт и данные не приходят — попытка; данные (progress) и идущая позиция его отодвигают;
 * до первого показа после загрузки и до первых данных после перемотки — 45 с; повисший повтор и повисшая
 * перемотка — тоже зависание; пауза, конец и ▶, которую браузер не пустил, — нет, и после паузы часы идут сначала;
 * пошло само до попытки — попытки нет. Тихое зависание после попытки и кадр без показа — player-frame-silent.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frame } = require("./player-frame-harness.cjs");

test("15 s without progress or data — a retry; data arriving or the position moving postpones it", () => {
  const f = frame();
  f.playAt(40);
  f.tick(10000);
  f.video.fire("progress");  // данные идут — позиция ещё стоит
  f.tick(10000);
  assert.deepEqual(f.pending(), []);
  f.tick(6000);
  assert.deepEqual([f.pending(), f.plate.hidden], [[1000], false]);
  const g = frame();
  g.playAt(40);
  for (let s = 0; s < 30; s++) {
    g.video._t += 1;
    g.video.fire("timeupdate");
    g.tick(1000);
  }
  assert.deepEqual([g.pending(), g.plate.hidden], [[], true], "playing is no stall");
});

test("a stalled video moving on by itself before the attempt needs none; a paused seek landing is no move", () => {
  const f = frame();
  f.playAt(40);
  f.tick(16000);
  assert.deepEqual(f.pending(), [1000]);
  f.posted.length = 0;
  f.video._t = 41;  // сеть вернулась — видео пошло
  f.video.fire("timeupdate");
  assert.deepEqual([f.pending(), f.plate.hidden, f.video.loads, f.times()], [[], true, 1, [41]]);
  const g = frame();
  g.playAt(40);
  g.tick(16000);
  g.bar(400 / 1440);  // зритель перемотал при плашке, старое видео пошло с новой точки
  g.video._t = 401;
  g.video.fire("timeupdate");
  assert.deepEqual([g.pending(), g.video.loads, g.video.currentTime], [[], 1, 401]);
  const h = frame();
  h.playAt(40);
  h.toggle();
  h.clock.now += 61000;  // минута на паузе: показ был «здоровым» давно
  h.fail(2);
  h.video._t = 39.9;  // перемотка легла чуть раньше точки, видео на паузе
  h.video.fire("timeupdate");
  assert.deepEqual([h.pending(), h.plate.hidden], [[1000], false]);
  h.run(1000);
  h.meta();
  h.fail(2);
  assert.deepEqual(h.pending(), [3000], "no fresh count in the middle of a restore");
});

test("before the first show after a load the limit is 45 s, the proxy's budget", () => {
  const f = frame();
  f.meta();
  f.video.play();  // ▶ нажат, а первый байт идёт долго: playing ещё не было
  f.tick(30000);
  assert.deepEqual([f.pending(), f.reloads()], [[], []]);
  f.tick(16000);  // 45 с тишины без показа — сразу к странице, без попытки (player-frame-silent)
  assert.deepEqual(f.reloads().map((m) => [m.time, m.why]), [[0, "retries"]]);
});

test("a reload or a seek that hangs is a stall too", () => {
  const f = frame();
  f.playAt(40);
  f.fail(2);
  f.run(1000);  // повтор: ни метаданных, ни ошибки; кадр уже показывал — 20 с, данные их продлевают
  f.tick(18000);
  f.video.fire("progress");
  f.tick(18000);
  assert.deepEqual([f.pending(), f.reloads()], [[], []]);
  f.tick(2000);
  assert.deepEqual(f.reloads().map((m) => [m.time, m.why]), [[40, "retries"]]);
  const e = frame();
  e.playAt(40);
  e.fail(2);
  e.run(1000);
  e.tick(10000);
  e.fail(2);  // повисший повтор упал ошибкой: попытка 2
  e.posted.length = 0;
  e.run(3000);
  e.meta();
  assert.deepEqual(e.times(), [40], "the hung reload's listeners are gone: one return");
  const g = frame();
  g.playAt(40);
  g.tick(10000);
  Object.assign(g.video, { _t: 900, seeking: true });  // перемотка, у которой запрос повис: часы — с её начала
  g.video.fire("seeking");
  g.tick(44000);
  assert.deepEqual(g.pending(), [], "before its first data a seek has the proxy's 45 s too");
  g.tick(2000);
  assert.deepEqual(g.pending(), [1000]);
  g.run(1000);
  g.video.seeking = false;
  g.meta();
  assert.equal(g.video.currentTime, 900);
  const h = frame();
  h.playAt(40);
  Object.assign(h.video, { _t: 600 });  // перемотка во время показа: первый байт через 20 с
  h.video.fire("seeking");
  h.tick(20000);
  assert.deepEqual(h.pending(), [], "a slow first byte after a seek is no stall");
  h.video._t = 601;  // данные пришли — видео пошло, дальше снова 15 с
  h.video.fire("timeupdate");
  h.tick(16000);
  assert.deepEqual(h.pending(), [1000]);
});

test("a pause, the end or ▶ the browser did not let through are no stall; after a pause the clock starts over", () => {
  const f = frame();
  f.playAt(40);
  f.toggle();
  f.tick(60000);
  assert.deepEqual([f.pending(), f.plate.hidden], [[], true]);
  f.toggle();  // снова ▶ после минуты паузы
  f.tick(2000);
  assert.deepEqual(f.pending(), []);
  const g = frame();
  g.playAt(40);
  Object.assign(g.video, { paused: true, ended: true });  // конец серии: у браузера и пауза
  g.video.fire("pause");
  g.video.fire("ended");
  g.tick(60000);
  assert.deepEqual(g.pending(), []);
  const h = frame();
  h.meta();
  h.video.play = () => Promise.reject(new Error("NotAllowedError"));  // браузер не пустил видео со звуком
  h.start.fire("click");
  h.tick(60000);
  assert.deepEqual(h.pending(), []);
});
