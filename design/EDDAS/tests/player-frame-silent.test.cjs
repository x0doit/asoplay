/*
 * Наш кадр плеера, тихое зависание (design/EDDAS/player/frame/04-recover.js, H2.1 шаг 2) на поддельных часах: ни
 * данных, ни ошибки — одна попытка с теми же ссылками, дальше просьба странице за свежими, без попыток 2 и 3; у кадра,
 * что уже показывал видео, попытке — 20 с, у кадра без показа — 45 с, бюджет прокси; пересозданный кадр, ещё не
 * показавший видео, просит страницу сразу после 45 с; второе тихое зависание меньше чем через минуту после
 * восстановления — сразу к странице, после минуты показа — снова попытка. Ошибкам показа — три попытки
 * (player-frame-recover).
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frame } = require("./player-frame-harness.cjs");

const asked = (f) => f.reloads().map((m) => [m.time, m.why]);
// #asoplay кадра: пересозданный страницей (js/player/frame-reload.js) отмечен rebuilt; качество и скорость признаком
// не служат — их может нести и кадр без отметки
const handoff = (data) => `#asoplay=${encodeURIComponent(JSON.stringify({ volume: 0.5, ...data }))}`;
const REBUILT = handoff({ quality: "720p", rate: 1, rebuilt: true });
// Показ идёт: позиция — секунда за секундой
const playFor = (f, seconds) => {
  for (let s = 0; s < seconds; s++) {
    f.clock.now += 1000;
    f.video._t += 1;
    f.video.fire("timeupdate");
  }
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

test("a frame that has shown nothing yet keeps the proxy's 45 s after its attempt too", () => {
  const f = frame();
  f.meta();
  f.video.play();  // ▶ нажат, а первых данных нет
  f.tick(46000);
  assert.deepEqual(f.pending(), [1000]);
  f.run(1000);
  f.tick(44000);
  assert.deepEqual(f.reloads(), []);
  f.tick(2000);
  assert.deepEqual(asked(f), [[0, "retries"]]);
});

test("a rebuilt frame that has shown nothing asks the page after 45 s at once; after a show it has its attempt", () => {
  const f = frame({ hash: REBUILT });
  f.meta();
  f.video.play();
  f.tick(44000);
  assert.deepEqual([f.pending(), f.reloads()], [[], []]);
  f.tick(2000);
  assert.deepEqual([asked(f), f.pending()], [[[0, "retries"]], [10000]], "no attempt with the same links");
  const g = frame({ hash: REBUILT });
  g.playAt(300);
  g.tick(16000);
  assert.deepEqual([g.pending(), g.reloads()], [[1000], []], "after a show it is a stall like any other");
  const h = frame({ hash: REBUILT });
  h.meta();
  h.video.play();
  h.fail(2);  // ошибка показа у пересозданного кадра — попытка, как всегда
  assert.deepEqual([h.pending(), h.reloads()], [[1000], []]);
  const k = frame({ hash: handoff({ quality: "720p", rate: 1 }) });  // качество и скорость без отметки — не пересоздан
  k.meta();
  k.video.play();
  k.tick(46000);
  assert.deepEqual([k.pending(), k.reloads()], [[1000], []], "without the mark it keeps its attempt 1");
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
