/*
 * Сценарий QA «fallback» — кадр не играет, страница сама идёт к другому плееру (js/player/fallback.js, H2 1b):
 * - первой озвучке «Торадоры» /src/videos даёт кадр CVH без видео серии: сервер отвечает кадром «Видео не найдено»
 *   с asoplay:frame-error (frame.py, 1a) — страница сама включает другую озвучку, плашка «Переключили на «…»»,
 *   «Видео пока не найдено» нет; снимки плашки — светлая и тёмная тема, компьютер и телефон;
 * - кадр без видео у каждой озвучки — после перебора (не больше 8 переходов) «Видео пока не найдено».
 * Какие кадры страница открывала — по запросам их документов: опрос раз в 250 мс не видит кадр ошибки, который
 * страница сменила быстрее (2026-11-29: через 80 мс). Гостем; сервер — с 1a (иначе кадр ошибки молчит и сценарий
 * красный).
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, check, shot, liveSocket, settle, watchConsole } = require("../lib.cjs");
const { routeFetch } = require("../local-names.cjs");

const TITLE = "/anime/4224-toradora/";
// Кадр CVH без видео: у «Торадоры» плейлист CVH пуст, сервер отвечает кадром ошибки not_found
const dead = n => `https://ru.yummyani.me/iframeCVH.html?dubbing_code=AnilibriaTV&anime_id=4224&episode=1&qa=${n}`;
// Номер «мёртвого» кадра в адресе кадра (qa=n — и в адресе /player/frame?url=…); не «мёртвый» — 0
const deadNo = url => Number((decodeURIComponent(url).match(/[?&]qa=(\d+)/) || [])[1] || 0);

async function open(browser, { viewport, colorScheme, allDead }) {
  const ctx = await browser.newContext({ viewport, colorScheme, locale: "ru-RU" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
  watchConsole(page, errors, "fallback");
  // Адреса кадров, которые страница открывала в окне плеера (кадры самой страницы), без #-части — по порядку
  const frames = [];
  page.on("request", r => {
    try {
      if (r.isNavigationRequest() && r.frame().parentFrame() === page.mainFrame()) frames.push(r.url().split("#")[0]);
    } catch (_) { /* запрос без кадра */ }
  });
  await liveSocket(page, null);
  const deadKeys = new Map();  // ключ озвучки → номер её «мёртвого» кадра
  await page.route(/\/src\/dubs\?/, async route => {
    const resp = await routeFetch(route);
    const list = await resp.json().catch(() => []);
    const voices = (list || []).filter(d => !/субтитры/i.test(d.name || ""));
    for (const d of allDead ? list || [] : voices.slice(0, 1)) deadKeys.set(d.key, deadKeys.size + 1);
    await route.fulfill({ response: resp, json: list });
  });
  await page.route(/\/src\/videos\?/, async route => {
    const n = deadKeys.get(new URL(route.request().url()).searchParams.get("key"));
    if (!n) return route.continue();
    await route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify([{ url: dead(n), quality: null, type: "iframe", headers: {}, source_name: "qa" }]) });
  });
  await page.goto(SITE + TITLE, { waitUntil: "domcontentloaded" });
  return { ctx, page, errors, frames };
}

// Состояние плеера: адрес кадра, плашка «Видео пока не найдено» и плашка поверх плеера
const look = page => page.evaluate(() => ({
  src: document.querySelector("#artplayer iframe")?.getAttribute("src") || "",
  unavailable: document.querySelector("#avPlayerOverlay:not(.hide) .unavail-title")?.textContent || "",
  notice: document.querySelector("#artplayer .player-shot-notice")?.textContent || "",
}));

module.exports = {
  async fallback(browser) {
    const views = [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]];
    for (const [device, viewport] of views) {
      for (const colorScheme of ["light", "dark"]) {
        const t = await open(browser, { viewport, colorScheme, allDead: false });
        let notice = "", now = {};
        for (let i = 0; i < 120 && !notice; i++) {  // до 30 с: мёртвый кадр, его сообщение и переход
          await t.page.waitForTimeout(250);
          now = await look(t.page);
          if (now.notice) notice = now.notice;
        }
        if (notice) {
          await t.page.locator("#artplayer").scrollIntoViewIfNeeded().catch(() => {});
          await shot(t.page, `fallback-notice-${device}-${colorScheme}`);
        }
        await settle(t.page, 1500);
        now = await look(t.page);
        const opened = t.frames.some(u => deadNo(u) === 1);  // «мёртвый» кадр первой озвучки открывался
        await check(t.page, `fallback ${device} ${colorScheme}: a dead first dub gives way to another by itself`,
          opened && !!now.src && !deadNo(now.src) && /^Переключили на «.+»$/.test(notice) && !now.unavailable,
          `${notice || "no notice"} | ${now.unavailable || "no plate"} | dead frame ${opened ? "opened" : "never opened"}`);
        await check(t.page, `fallback ${device} ${colorScheme}: no page errors`, !t.errors.length,
          t.errors.join(" | "));
        await t.ctx.close();
      }
    }

    // У каждой озвучки кадр без видео — перебор кончается «Видео пока не найдено»
    const t = await open(browser, { viewport: { width: 1440, height: 900 }, colorScheme: "light", allDead: true });
    let now = {};
    for (let i = 0; i < 240 && !now.unavailable; i++) {  // до 60 с
      await t.page.waitForTimeout(250);
      now = await look(t.page);
    }
    const opened = new Set(t.frames.filter(deadNo));  // разные «мёртвые» кадры, что страница открывала
    await check(t.page, "fallback: nothing plays — «Видео пока не найдено» after at most 8 switches",
      now.unavailable === "Видео пока не найдено" && opened.size >= 2 && opened.size <= 9, `${opened.size} frames`);
    await check(t.page, "fallback: no page errors when nothing plays", !t.errors.length, t.errors.join(" | "));
    await t.ctx.close();
  },
};
