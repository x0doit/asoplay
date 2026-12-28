/*
 * QA показа нашего плеера после сбоя, общее для сценариев player-recover и player-recover-viewer: тайтл с нашим кадром,
 * где видео идёт с 1:40, состояние видео и плашки, ожидание возврата показа у нужной секунды, пометка окна кадра (видно
 * пересоздание), перемотка видео и ползунком, задержанные запросы к /player/proxy. Наш кадр — кадр библиотеки
 * AsoPlayer: плашка, ▶ и полоса — его узлы ap-recover, ap-start и ap-seek.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { USER, check } = require("./lib.cjs");
const { chatDb } = require("./chat-mock.cjs");
const { playAt, openTitle } = require("./chat-page.cjs");

const PROXY = /\/player\/proxy\?/;
const SEEK = 700;
const state = (frame) => frame.evaluate(() => {
  const v = document.querySelector("video"), plate = document.querySelector(".ap-recover");
  const start = document.querySelector(".ap-start");
  return v && { t: v.currentTime, paused: v.paused, muted: v.muted, volume: Math.round(v.volume * 100) / 100,
    plate: plate && !plate.hidden ? plate.textContent : "", start: !!start && !start.classList.contains("is-hidden"),
    errors: window.__qaErrors || [] };
}).catch(() => null);
// Кадр с <video> сейчас: после пересоздания — уже новый
async function currentFrame(page) {
  for (const f of page.frames()) {
    if (await f.evaluate(() => !!document.querySelector("video")).catch(() => false)) return f;
  }
  return null;
}
// Показ вернулся у секунды at: видео идёт (paused — стоит), плашки нет, позиция — от at − 2 до at + 15
async function resumedNear(page, at, timeout, paused = false) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    const frame = await currentFrame(page);
    last = frame && await state(frame);
    const near = last && last.t >= at - 2 && last.t <= at + 15;
    if (near && last.paused === paused && !last.plate) return { frame, ...last };
    await page.waitForTimeout(500);
  }
  return { frame: null, ...(last || {}) };
}
// Плашка с этим текстом в кадре — ждём до ms
async function plateShows(page, frame, text, ms) {
  for (let waited = 0; waited < ms; waited += 500) {
    if ((await state(frame))?.plate === text) return true;
    await page.waitForTimeout(500);
  }
  return false;
}
const detail = (s) => `t=${s.t == null ? "—" : s.t.toFixed(1)}, paused=${s.paused}, plate=${s.plate || "—"}, `
  + `errors=${(s.errors || []).join(",") || "—"}`;
// Окно кадра на странице помечено свойством (не атрибутом: cloneNode его не копирует) — так видно пересоздание
const markFrame = (page) => page.evaluate(() => { document.querySelector(".player-frame").__qa = "first"; });
const sameFrame = (page) => page.evaluate(() => document.querySelector(".player-frame")?.__qa === "first");

// Тайтл с нашим кадром; play — видео идёт с 1:40 без звука, ошибки видео кадр пишет в __qaErrors
async function start(browser, tag, { play = true } = {}) {
  const t = await openTitle(browser, { width: 1440, height: 900, db: chatDb({ me: USER }) });
  if (!t.frame) {
    await check(t.page, `${tag}: the title has our player frame`, false);
    await t.ctx.close();
    return null;
  }
  await t.frame.evaluate(() => {
    window.__qaErrors = [];
    const v = document.querySelector("video");
    v.addEventListener("error", () => window.__qaErrors.push(v.error ? v.error.code : 0));
  });
  await markFrame(t.page);
  if (!play) return t;
  await playAt(t.frame, 100);
  let going = false;
  for (let i = 0; i < 30 && !going; i++) {
    const s = await state(t.frame);
    going = !!s && !s.paused && s.t > 101;
    if (!going) await t.page.waitForTimeout(500);
  }
  await check(t.page, `${tag}: the video plays from 1:40 before the break`, going);
  if (going) return t;
  await t.ctx.close();
  return null;
}
const seek = (frame, at) => frame.evaluate((s) => { document.querySelector("video").currentTime = s; }, at);
// Зритель тянет ползунок к секунде at (полоса — тысячные доли длительности; при плашке — последней известной)
const seekBar = (frame, at, duration) => frame.evaluate(([s, d]) => {
  const bar = document.querySelector(".ap-seek");
  bar.value = String(Math.round(s / d * 1000));
  bar.dispatchEvent(new Event("input"));
  bar.dispatchEvent(new Event("change"));
}, [at, duration]);
// Запросы к /player/proxy держим, пока hold() не отпустит: release() пускает задержанные дальше
async function holdProxy(page) {
  let on = false;
  const held = [];
  await page.route(PROXY, (route) => (on ? held.push(route) : route.continue()));
  return {
    hold: () => { on = true; },
    release: async () => {
      on = false;
      for (const route of held.splice(0)) await route.continue().catch(() => {});
    },
  };
}

module.exports = { PROXY, SEEK, state, currentFrame, resumedNear, plateShows, detail, sameFrame, start, seek, seekBar,
  holdProxy };
