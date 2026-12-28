/*
 * Наш кадр плеера и страница во время восстановления (design/EDDAS/player/frame/05-page.js): показ вернулся сам, пока
 * страница решает, — просьба снимается, поздний отказ и молчание не ставят «Видео не загрузилось» поверх видео; смена
 * качества во время проверки сервера — тоже; новое желание зрителя уходит следом за просьбой; повисший повтор,
 * вернувшийся сам, второго не даёт; значок ▶/пауза — по желанию зрителя. Ожидание сервера — player-frame-server.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frame } = require("./player-frame-harness.cjs");

const NO = { type: "asoplay:frame-reload-no" };
const sent = (f, type) => f.posted.filter((m) => m.type === type);
const playing = (f) => f.body.classList.contains("playing");
const shown = (f) => !f.start.classList.contains("hidden");

test("the show back by itself while the page decides: the request is taken back, a late refusal is nothing", () => {
  const f = frame();
  f.playAt(100);
  for (const ms of [1000, 3000, 6000]) {
    f.fail(2);
    f.run(ms);
    f.meta();
    f.video.fire("playing");
  }
  f.tick(16000);  // четвёртое зависание: попытки кончились — просьба странице
  assert.deepEqual(f.reloads().map((m) => m.why), ["retries"]);
  f.video._t += 1;  // и видео пошло само
  f.video.fire("timeupdate");
  assert.equal(sent(f, "asoplay:frame-reload-cancel").length, 1);
  f.fromPage(NO);
  f.run(10000);
  assert.deepEqual([f.plate.hidden, shown(f), f.video.paused], [true, false, false]);
  f.posted.length = 0;
  f.fail(2);
  assert.equal(f.reloads().length, 1, "attempts are not switched off");
});

test("a quality picked while the page checks the server takes the request back", () => {
  const f = frame();
  f.playAt(200);
  f.fail(4);
  f.pick(1);
  assert.equal(sent(f, "asoplay:frame-reload-cancel").length, 1);
  f.meta();
  f.fromPage(NO);
  assert.deepEqual([f.plate.hidden, f.video.paused, f.video.currentTime], [true, false, 200]);
});

test("the viewer's new wish follows a waiting request; without a request nothing goes", () => {
  const f = frame();
  f.fail(4);  // ссылка мертва уже при открытии: просьба ушла, а ▶ ещё не нажимали
  assert.equal(f.reloads()[0].play, false);
  f.toggle();
  f.toggle();
  assert.deepEqual(sent(f, "asoplay:frame-reload-wish").map((m) => m.play), [true, false]);
  const g = frame();
  g.playAt(10);
  g.toggle();
  g.toggle();
  assert.deepEqual(sent(g, "asoplay:frame-reload-wish"), []);
});

test("a hung reload that answers while the page decides takes the request back and leaves no second reload", () => {
  const f = frame();
  f.playAt(40);
  f.fail(2);
  f.run(1000);
  f.tick(22000);  // повтор повис: кадр уже показывал — 20 с, потом просьба странице, без попытки 2
  assert.deepEqual([f.reloads().length, f.pending()], [1, [10000]]);
  f.meta();
  assert.deepEqual([sent(f, "asoplay:frame-reload-cancel").length, f.pending(), f.video.loads, f.video.currentTime],
    [1, [], 2, 40]);
});

test("the ▶/pause icon follows the wish: an attempt, a refusal, «Продолжить», a play the browser blocks", () => {
  const f = frame();
  f.meta();
  f.video.play = () => Promise.reject(new Error("NotAllowedError"));  // браузер не пускает видео со звуком
  f.start.fire("click");
  assert.equal(playing(f), false);
  f.fail(2);
  assert.equal(playing(f), true, "the attempt shows the wish");
  f.run(1000);
  f.meta();
  assert.equal(playing(f), false, "blocked again after the restore: the icon says pause");
  const g = frame();
  g.playAt(300);
  g.fail(4);
  g.fromPage(NO);
  assert.equal(playing(g), false);
  g.start.fire("click");
  assert.equal(playing(g), true);
});
