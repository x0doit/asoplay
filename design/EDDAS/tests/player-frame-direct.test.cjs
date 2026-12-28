/*
 * Наш кадр плеера с потоком Kodik напрямую (design/EDDAS/player/frame/04-direct.js): видео идёт с CDN, сбой до
 * первого показа сразу переводит все качества на запасной путь через прокси, с точкой возврата и без попыток на CDN;
 * разметка кнопок уходит странице с frame-ready. Срок ссылок вышел — прокси не поможет: просьба идёт странице.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frame } = require("./player-frame-harness.cjs");

const SOURCES = [
  { label: "720p", url: "https://p1.solodcdn.test/720.m3u8", proxy: "/player/proxy?url=c720&from=direct" },
  { label: "480p", url: "https://p1.solodcdn.test/480.m3u8", proxy: "/player/proxy?url=c480&from=direct" },
];
const MARKS = { own: true, opening: [42, 134], ending: [1320, 1410] };

test("direct: the proxy at once before the first show, the page once the links' term is over", () => {
  const f = frame({ direct: { expiresIn: 3600, marks: MARKS }, sources: SOURCES });
  const ready = f.posted.find((m) => m.type === "asoplay:frame-ready");
  assert.deepEqual(JSON.parse(JSON.stringify(ready.marks)), MARKS);  // объект из песочницы vm — через JSON
  f.fail(2);  // CDN не ответил, видео ещё не показывали: прокси сейчас, без попыток на CDN
  assert.deepEqual([f.video.src, f.plate.hidden, f.pending().includes(1000)], [SOURCES[0].proxy, false, false]);
  f.fromPage({ type: "asoplay:seek", time: 300 });  // «Продолжить с 5:00», пока восстанавливаемся
  f.meta();
  assert.deepEqual([f.times().pop(), f.plate.hidden], [300, true]);
  f.pick(1);  // другое качество — тоже через прокси
  assert.equal(f.video.src, SOURCES[1].proxy);
  assert.deepEqual(f.reloads(), []);
  // Ссылки на минуту: показ шёл, срок вышел, источник не годится — странице, а не на прокси
  const g = frame({ direct: { expiresIn: 60, marks: null }, sources: SOURCES });
  g.playAt(100);
  g.clock.now += 61000;
  g.fail(4);
  assert.deepEqual(g.reloads().map((m) => [m.time, m.why]), [[100, "source"]]);
  assert.equal(g.video.src, "");
});
