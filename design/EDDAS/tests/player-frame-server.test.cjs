/*
 * Наш кадр плеера ждёт сервер (design/EDDAS/player/frame/05-page.js): проверка — с первой попыткой, раз за
 * восстановление и со сроком; «Нет связи с сервером» — без попыток; страница сказала «жив» — сразу заново; кадр ждёт
 * её на 10 с дольше срока, потом отказ, и поздний «жив» после отказа ничего не меняет; frame-down вместо пересоздания
 * (ошибка 4 при перезапуске сервера) — тот же путь, и во время просьбы; ▶ во время ожидания — проверить сразу; поздние
 * ответы после возврата показа — ничто; повисший повтор второй попытки — 15 с, потом просьба странице.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frame } = require("./player-frame-harness.cjs");

const DOWN = { type: "asoplay:frame-down" }, UP = { type: "asoplay:frame-up" };
const NO = { type: "asoplay:frame-reload-no" };
// Сообщения из песочницы кадра — копией здешним объектом: у песочницы свои прототипы
const checks = (f) => f.posted.filter((m) => m.type === "asoplay:frame-check").map((m) => ({ ...m }));
const shown = (f) => !f.start.classList.contains("hidden");

test("the check goes with the first attempt, once per restore, with a deadline; «Нет связи» spends no attempts", () => {
  const f = frame();
  f.playAt(100);
  f.fail(2);
  f.run(1000);
  f.fail(2);
  assert.deepEqual(checks(f), [{ type: "asoplay:frame-check", wait: 30000 }]);
  f.fromPage(DOWN);
  assert.deepEqual([f.plate.textContent, f.pending()], ["Нет связи с сервером", [40000]]);
  f.tick(50000);
  assert.deepEqual([f.pending(), f.video.loads], [[40000], 2], "no attempts while the server is away");
  f.fromPage(UP);
  assert.deepEqual([f.video.loads, f.plate.textContent, f.pending()], [3, "Восстанавливаем видео…", []]);
  f.meta();
  assert.deepEqual([f.video.currentTime, f.video.paused, f.plate.hidden], [100, false, true]);
  f.fail(2);
  assert.equal(checks(f).length, 2, "a new restore asks again");
});

test("the frame waits 10 s past the page's deadline, then refuses; a late «alive» after that is nothing", () => {
  const f = frame();
  f.playAt(100);
  f.fail(2);
  f.fromPage(DOWN);
  f.run(40000);
  assert.deepEqual([f.plate.textContent, shown(f), f.start.getAttribute("aria-label")],
    ["Видео не загрузилось", true, "Продолжить"]);
  const loads = f.video.loads;
  f.fromPage(UP);
  assert.deepEqual([f.video.loads, f.plate.textContent], [loads, "Видео не загрузилось"]);
});

test("frame-down instead of a rebuild (error 4 while the server restarts) takes the same wait", () => {
  const f = frame();
  f.playAt(200);
  f.fail(4);
  f.fromPage(DOWN);
  assert.deepEqual([f.plate.textContent, f.pending()], ["Нет связи с сервером", [40000]], "the 10 s silence went");
  f.fromPage(NO);  // просьбы больше нет — и отказа нет
  assert.equal(f.plate.textContent, "Нет связи с сервером");
  f.fromPage(UP);
  assert.deepEqual([f.video.loads, f.plate.textContent], [2, "Восстанавливаем видео…"]);
  f.meta();
  assert.deepEqual([f.video.currentTime, f.video.paused], [200, false]);
});

test("▶ while waiting for the server asks the page to check now; a pause does not; without a wait nothing goes", () => {
  const f = frame();
  f.playAt(100);
  f.fail(2);
  f.fromPage(DOWN);
  f.toggle();
  assert.equal(checks(f).length, 1);
  f.toggle();
  assert.deepEqual(checks(f).slice(1), [{ type: "asoplay:frame-check", wait: 30000 }]);
  const g = frame();
  g.playAt(100);
  g.fail(2);
  g.toggle();
  g.toggle();
  assert.equal(checks(g).length, 1);
});

test("late answers after the show is back are nothing; a source error while waiting asks no rebuild", () => {
  const f = frame();
  f.playAt(100);
  f.fail(2);
  f.run(1000);
  f.meta();
  f.fromPage(DOWN);
  f.fromPage(UP);
  assert.deepEqual([f.plate.hidden, f.video.loads], [true, 2]);
  const g = frame();
  g.playAt(100);
  g.fail(2);
  g.run(1000);
  g.fromPage(DOWN);
  g.fail(4);  // повтор, начатый до ответа страницы, не открылся — сервера нет, просить пересоздание незачем
  assert.deepEqual([g.reloads(), g.plate.textContent], [[], "Нет связи с сервером"]);
});

test("a hanging reload of the second attempt has 15 s, not the proxy's 45 s, and then asks the page", () => {
  const f = frame();
  f.playAt(40);
  f.fail(2);
  f.run(1000);
  f.fail(2);  // повтор упал ошибкой сразу: попытка 2
  assert.deepEqual(f.pending(), [3000]);
  f.run(3000);
  f.tick(14000);
  assert.deepEqual([f.pending(), f.posted.filter((m) => m.type === "asoplay:frame-reload")], [[], []]);
  f.tick(2000);
  assert.deepEqual(f.posted.filter((m) => m.type === "asoplay:frame-reload").map((m) => m.why), ["retries"],
    "silent: no third attempt with the same links");
});
