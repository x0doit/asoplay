/*
 * Сценарий QA «player-tip» — время над полосой нашего плеера и громкость стрелками (задача владельца 25.11): мышь над
 * полосой — время точки (и при масштабе экрана 125 %), при перетаскивании — время ползунка, на телефоне — пока палец
 * тянет; у полосы — время словами; ↑ и ↓ в кадре и со страницы — громкость по 5 % с плашкой уровня, из «выключено» ↑
 * включает звук, громкость сохраняется. Со страницы — правило, как у YouTube: играет — громкость; на паузе — громкость
 * после нажатия по блоку плеера и прокрутка после нажатия по странице. Ползунок полосы в фокусе: ↑ и ↓ — громкость, → —
 * перемотка. В чате серии и поиске стрелки свои; без плеера страница листается. Снимки — владельцу.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, check, shot } = require("../lib.cjs");
const { chatDb } = require("../chat-mock.cjs");
const { playAt, openTitle, until } = require("../chat-page.cjs");

const fmt = (v) => {
  v = Math.max(0, Math.floor(v));
  const h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60), s = String(v % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
};
const state = (frame) => frame.evaluate(() => {
  const v = document.querySelector("video"), tip = document.querySelector(".ap-tip");
  const level = document.querySelector(".ap-level"), r = tip.getBoundingClientRect();
  return { volume: Math.round(v.volume * 100) / 100, muted: v.muted, duration: v.duration,
    tip: tip.hidden ? null : tip.textContent,
    inside: r.left >= 0 && r.right <= innerWidth, level: level.hidden ? null : level.textContent,
    spoken: document.querySelector(".ap-seek").getAttribute("aria-valuetext") || "" };
});
// Точка полосы с долей f в координатах страницы (середина ползунка ходит от края до края минус 8 px)
const at = (box, f) => ({ x: box.x + 8 + f * (box.width - 16), y: box.y + box.height / 2 });
const expected = (duration, f) => fmt(duration * Math.round(f * 1000) / 1000);
// Плеер в середину окна: на 1600×900 и на телефоне он ниже первого экрана, а мышь и палец ходят по точкам окна
const inView = async (page) => {
  await page.locator(".player-frame").evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.waitForTimeout(300);
};
// playAt выключает звук; слышно level — шаг громкости виден от известного уровня
const hear = (frame, level) => frame.evaluate((l) => {
  const v = document.querySelector("video");
  v.volume = l;
  v.muted = false;
}, level);

async function desktopTip(browser, scale = 1) {
  const tag = scale === 1 ? "tip" : `tip at ${scale * 100} %`;
  const { ctx, page, frame, errors } = await openTitle(browser,
    { width: 1600, height: 900, scale, db: chatDb({ me: USER }) });
  if (!frame) { await check(page, `${tag}: the title has our player frame`, false); await ctx.close(); return; }
  await playAt(frame, 100, false);
  await inView(page);
  const box = await frame.locator(".ap-seek").boundingBox();
  // Мышь — на пикселе экрана, как настоящая (при масштабе 125 % — шаг 0,8 px): кадр плеера может стоять на дробном, и
  // доля 0.8 точно не попадает. Подсказка — время, куда ляжет нажатие в этой точке: сверяем с ползунком после нажатия
  const p = at(box, 0.8);
  p.x = Math.round(p.x * scale) / scale;
  await page.mouse.move(p.x, p.y, { steps: 3 });
  await page.waitForTimeout(300);
  const hover = await state(frame);
  if (scale === 1) await shot(page, "player-tip-hover");
  await page.mouse.down();
  const pressed = await frame.evaluate(() => Number(document.querySelector(".ap-seek").value) / 1000);
  await page.mouse.up();
  await check(page, `${tag}: the mouse over the bar shows the time where a press there lands, inside the frame`,
    hover.tip === expected(hover.duration, pressed) && Math.abs(pressed - 0.8) < 0.01 && hover.inside,
    JSON.stringify({ ...hover, pressed }));
  const from = at(box, 0.3), to = at(box, 0.55);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.waitForTimeout(250);
  const drag = await state(frame);
  const thumb = await frame.evaluate(() => Number(document.querySelector(".ap-seek").value) / 1000);
  if (scale === 1) await shot(page, "player-tip-drag");
  await page.mouse.up();
  await page.mouse.move(box.x + box.width / 2, box.y - 120);
  await page.waitForTimeout(300);
  const gone = await state(frame);
  await check(page, `${tag}: dragging shows the thumb's time; the tip leaves with the mouse; the bar speaks the time`,
    drag.tip === expected(drag.duration, thumb) && gone.tip === null && /из/.test(gone.spoken),
    JSON.stringify({ drag: drag.tip, thumb, gone: gone.tip, spoken: gone.spoken }));
  await check(page, `${tag}: no page errors`, errors.length === 0, errors.join(" | "));
  await ctx.close();
}

async function phoneTip(browser) {
  const opts = { phone: true, width: 390, height: 844, db: chatDb({ me: USER }) };
  const { ctx, page, frame } = await openTitle(browser, opts);
  if (!frame) { await check(page, "tip phone: the title has our player frame", false); await ctx.close(); return; }
  await playAt(frame, 100, false);
  await frame.evaluate(() => document.body.classList.remove("is-controls-hidden"));
  await inView(page);
  const box = await frame.locator(".ap-seek").boundingBox();
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, p) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p.x, y: p.y }] : [] });
  const a = at(box, 0.2), b = at(box, 0.6);
  await touch("touchStart", a);
  for (let i = 1; i <= 6; i++) await touch("touchMove", { x: a.x + (b.x - a.x) * i / 6, y: a.y });
  await page.waitForTimeout(250);
  const dragging = await state(frame);
  await shot(page, "player-tip-phone");
  await touch("touchEnd", null);
  await page.waitForTimeout(300);
  const after = await state(frame);
  await check(page, "tip phone: the time shows while the finger drags the thumb and goes with the finger",
    !!dragging.tip && dragging.inside && after.tip === null,
    JSON.stringify({ dragging: dragging.tip, after: after.tip }));
  await ctx.close();
}

async function volume(browser) {
  const { ctx, page, frame, errors } = await openTitle(browser, { width: 1600, height: 900, db: chatDb({ me: USER }) });
  if (!frame) { await check(page, "volume: the title has our player frame", false); await ctx.close(); return; }
  await playAt(frame, 100, false);
  await hear(frame, 0.5);
  await inView(page);  // снимок плашки — владельцу: плеер в окне
  await page.locator(".player-frame").focus();
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(150);
  const up = await state(frame);
  const plate = await frame.locator(".ap-level").boundingBox(), vp = page.viewportSize();
  await shot(page, "player-volume-level");
  const kept = await frame.evaluate(() => !document.querySelector(".ap-level").hidden);
  await check(page, "volume: the level plate is inside the window on the owner's picture",
    !!plate && kept && plate.x >= 0 && plate.y >= 0 && plate.x + plate.width <= vp.width
      && plate.y + plate.height <= vp.height, JSON.stringify({ plate, kept }));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const down = await state(frame);
  await frame.evaluate(() => { document.querySelector("video").muted = true; });
  await page.keyboard.press("ArrowUp");
  const unmuted = await state(frame);
  await check(page, "volume in the frame: ↑ +5 % with «Громкость 55 %», ↓ −5 %, ↑ from muted turns the sound on at 5 %",
    up.volume === 0.55 && up.level === "Громкость 55 %" && down.volume === 0.45 && unmuted.volume === 0.05
      && !unmuted.muted, JSON.stringify({ up, down: down.volume, unmuted }));
  // Кадр пишет громкость странице сообщением (volumechange), а она — в своё хранилище: ждём, а не читаем сразу
  await until(page, (v) => JSON.parse(localStorage.getItem("av_player_volume") || "null")?.volume === v,
    0.05, 3000);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("av_player_volume") || "null"));
  await check(page, "volume: the new level is saved for the next player", saved?.volume === 0.05 && !saved.muted,
    JSON.stringify(saved));

  // Со страницы, правило как у YouTube: клавиша — и что стало с громкостью и прокруткой
  const pageKey = async (key) => {
    const y = await page.evaluate(() => scrollY);
    await page.keyboard.press(key);
    await page.waitForTimeout(350);
    return { volume: (await state(frame)).volume, scrolled: (await page.evaluate(() => scrollY)) !== y };
  };
  await page.click("#avAboutTitle");  // по странице вне плеера — по описанию под ним, без дальнего прыжка к шапке
  await playAt(frame, 100, true);
  await hear(frame, 0.5);
  await page.waitForTimeout(800);
  const playing = await pageKey("ArrowUp");
  await frame.evaluate(() => document.querySelector("video").pause());
  await page.waitForTimeout(500);
  const pausedPage = await pageKey("ArrowDown");
  await page.locator(".player-frame").focus();  // был в кадре: нажатие ниже уронит фокус на main вне блока
  await page.click(".ep-panel .ed-panel__head");  // нажали по блоку плеера (список серий)
  const pausedPlayer = await pageKey("ArrowDown");
  await check(page, "volume from the page: playing — ↑ to the player; paused after a press on the page — ↓ scrolls; "
    + "paused after a press on the player block — ↓ to the player",
    playing.volume === 0.55 && !playing.scrolled && pausedPage.volume === 0.55 && pausedPage.scrolled
      && pausedPlayer.volume === 0.5 && !pausedPlayer.scrolled, JSON.stringify({ playing, pausedPage, pausedPlayer }));
  // Ползунок полосы в фокусе: ↑ — громкость (не его родной шаг), → — перемотка на 5 с, как раньше
  await frame.focus(".ap-seek");
  const t0 = await frame.evaluate(() => document.querySelector("video").currentTime);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(400);
  const slider = await frame.evaluate(() => ({ volume: Math.round(document.querySelector("video").volume * 100) / 100,
    time: document.querySelector("video").currentTime }));
  await check(page, "volume: on the focused seek bar ↑ changes the volume and → still seeks 5 s",
    slider.volume === 0.55 && Math.round(slider.time - t0) === 5, JSON.stringify({ ...slider, t0 }));

  await playAt(frame, 100, true);
  await hear(frame, 0.5);
  await page.click(".sp-chat__btn");
  await page.waitForSelector(".chat-compose textarea", { timeout: 15000 }).catch(() => {});
  const fields = {};
  for (const field of [".chat-compose textarea", "#appSearchInput"]) {
    await page.click(field);
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowDown");
    fields[field] = (await state(frame)).volume;
  }
  await check(page, "volume: arrows in the episode chat and in the search stay there",
    Object.values(fields).every((v) => v === 0.5), JSON.stringify(fields));
  await check(page, "volume: no page errors", errors.length === 0, errors.join(" | "));
  await page.goto(SITE + "/catalog", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  const yc = await page.evaluate(() => scrollY);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(400);
  await check(page, "volume: without a player the arrows scroll the page", (await page.evaluate(() => scrollY)) > yc);
  await ctx.close();
}

module.exports = {
  async playerTip(browser) { await desktopTip(browser); await desktopTip(browser, 1.25); await phoneTip(browser); },
  async playerVolume(browser) { await volume(browser); },
};
