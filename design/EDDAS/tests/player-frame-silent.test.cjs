/*
 * Наш кадр плеера, тихое зависание (design/EDDAS/player/frame/04-recover.js, H2.1 шаги 2 и 2б) на поддельных часах:
 * ни данных, ни ошибки — одна попытка с теми же ссылками, дальше просьба странице за свежими, без попыток 2 и 3; у
 * кадра, что уже показывал видео, попытке — 20 с; кадр, ещё не показавший видео (первый, после смены источника, после
 * «Повторить»), просит страницу сразу после 45 с тишины, без попытки; перемотка показа не отменяет — после неё до
 * первых данных 45 с и попытка; данные, что приходят понемногу, — не тишина;
 * второе тихое зависание меньше чем через минуту после восстановления — сразу к странице, после минуты показа — снова
 * попытка. Ошибкам показа — три попытки (player-frame-recover), попытке кадра без показа — 45 с.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frame } = require("./player-frame-harness.cjs");

const asked = (f) => f.reloads().map((m) => [m.time, m.why]);
// #asoplay кадра, который страница пересоздала после смены источника: качество и скорость
const handoff = (data) => `#asoplay=${encodeURIComponent(JSON.stringify({ volume: 0.5, ...data }))}`;
const AFTER_SWITCH = handoff({ quality: "720p", rate: 1 });
// Показ идёт: позиция — секунда за секундой
const playFor = (f, seconds) => {
  for (let s = 0; s < seconds; s++) {
    f.clock.now += 1000;
    f.video._t += 1;
    f.video.fire("timeupdate");
  }
};
// ▶ нажат, а первых данных нет
const waiting = (hash) => {
  const f = frame({ hash });
  f.meta();
  f.video.play();
  return f;
};

test("a silent stall in the middle of a show: one attempt with 20 s, then the page, no attempts 2 and 3", () => {
  const f = frame();
  f.playAt(40);
  f.tick(16000);
  assert.deepEqual(f.pending(), [1000]);
  f.run(1000);  // попытка 1: повтор повис — ни метаданных, ни ошибки
  f.tick(18000);
  assert.deepEqual([f.pending(), f.reloads()], [[], []]);
  f.tick(2000);
  assert.deepEqual([asked(f), f.pending()], [[[40, "retries"]], [10000]]);
});

test("a first frame that has shown nothing asks the page after 45 s of silence, with no attempt", () => {
  const f = waiting();
  f.tick(44000);
  assert.deepEqual([f.pending(), f.reloads()], [[], []]);
  f.tick(2000);
  assert.deepEqual([asked(f), f.pending()], [[[0, "retries"]], [10000]], "no attempt with the same links");
});

test("a frame rebuilt after a switch that has shown nothing does the same; after a show it has its attempt", () => {
  const f = waiting(AFTER_SWITCH);
  f.tick(44000);
  assert.deepEqual([f.pending(), f.reloads()], [[], []]);
  f.tick(2000);
  assert.deepEqual([asked(f), f.pending()], [[[0, "retries"]], [10000]]);
  const g = frame({ hash: AFTER_SWITCH });
  g.playAt(300);
  g.tick(16000);
  assert.deepEqual([g.pending(), g.reloads()], [[1000], []], "after a show it is a stall like any other");
});

test("a seek does not undo a show: 45 s to the first data after it, then the attempt, not the page", () => {
  const f = frame();
  f.playAt(40);
  f.bar(600 / 1440);  // зритель перемотал, с новой точки данных нет
  f.tick(44000);
  assert.deepEqual([f.pending(), f.reloads()], [[], []]);
  f.tick(2000);
  assert.deepEqual([f.pending(), f.reloads()], [[1000], []]);
});

test("an error of a frame that has shown nothing gets an attempt; the attempt has the proxy's 45 s", () => {
  const f = waiting();
  f.fail(2);
  assert.deepEqual([f.pending(), f.reloads()], [[1000], []]);
  f.run(1000);  // попытка повисла молча
  f.tick(44000);
  assert.deepEqual(f.reloads(), []);
  f.tick(2000);
  assert.deepEqual(asked(f), [[0, "retries"]]);
});

test("data coming in bit by bit is no silence: no attempt and no request until 45 s after the last data", () => {
  const f = waiting();
  for (let i = 0; i < 6; i++) {  // минута медленного первого байта: данные каждые 10 с, позиция стоит
    f.tick(10000);
    f.video.fire("progress");
  }
  assert.deepEqual([f.pending(), f.reloads()], [[], []]);
  f.tick(44000);
  assert.deepEqual([f.pending(), f.reloads()], [[], []]);
  f.tick(2000);
  assert.deepEqual([asked(f), f.pending()], [[[0, "retries"]], [10000]]);
});

test("a second silent stall within a minute of a restore asks the page; after a minute of show it is attempt 1", () => {
  const f = frame();
  f.playAt(40);
  f.tick(16000);
  f.run(1000);
  f.meta();  // попытка вернула показ
  f.video.fire("playing");
  f.tick(16000);  // и снова тихо, меньше минуты спустя
  assert.deepEqual(asked(f), [[40, "retries"]]);
  const g = frame();
  g.playAt(40);
  g.tick(16000);
  g.run(1000);
  g.meta();
  g.video.fire("playing");
  playFor(g, 61);  // минута показа после восстановления: счёт попыток сначала
  g.tick(16000);
  assert.deepEqual([g.pending(), g.reloads()], [[1000], []]);
});

test("an error after a silent attempt still gets the error's attempts", () => {
  const f = frame();
  f.playAt(40);
  f.tick(16000);
  f.run(1000);
  f.fail(2);  // повтор упал ошибкой: это не тихо — попытка 2
  assert.deepEqual([f.pending(), f.reloads()], [[3000], []]);
});
