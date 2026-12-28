/*
 * Сценарий QA «landscape» — телефон боком: плеер с шапкой помещается между шапкой сайта и нижней панелью.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, check, shot, settle } = require("../lib.cjs");

module.exports = {
  // A phone turned sideways: the player with its head fits between the site header and the tab bar.
  async landscape(browser) {
    for (const vp of [{ width: 844, height: 390 }, { width: 740, height: 360 }]) {
      const ctx = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: "dark", locale: "ru-RU" });
      const page = await ctx.newPage();
      await page.goto(SITE + "/anime/52991", { waitUntil: "domcontentloaded" }); await settle(page, 6000);
      const tapped = Date.now();
      await page.tap("#avCtaPlay");
      // «Смотреть» прокручивает плавно (около 350 мс). Готовность — шапка плеера на месте и стоит: голова не выше шапки
      // сайта, видео не ниже нижней панели, два кадра без сдвига, не дольше 4 с. Ждём циклом в page.evaluate: он
      // дожидается обещания, а waitForFunction считает готовым само обещание — прежнее «два кадра» не ждало ничего,
      // и мерили через 300 мс, на краю прокрутки: «head 190, video 504 at limit 390» (QA-FLAKY-1). Предел — 1 px:
      // значок чата в 40 px однажды сделал шапку выше на 4 px, и видео ушло под панель
      const placed = await page.evaluate(() => new Promise(done => {
        // Нет шапки, плеера или видео (вёрстку поменяли, кадр не встал) — null: цикл дойдёт до 4 с и вернёт false, а не
        // повиснет на исключении внутри requestAnimationFrame
        const at = () => {
          try {
            const r = s => document.querySelector(s).getBoundingClientRect();
            const tab = document.querySelector(".app-tabbar"), barOn = tab && getComputedStyle(tab).display !== "none";
            const limit = barOn ? tab.getBoundingClientRect().top : innerHeight;
            return { head: r(".sp-head").top, header: r(".app-header").bottom, video: r(".sp-video").bottom, limit };
          } catch (_) {
            return null;
          }
        };
        const start = performance.now();
        const step = prev => requestAnimationFrame(() => requestAnimationFrame(() => {
          const now = at();
          const still = prev && now && Math.abs(now.head - prev.head) < 0.5;
          if (still && now.head >= now.header - 1 && now.video <= now.limit + 1) return done(true);
          return performance.now() - start > 4000 ? done(false) : step(now);
        }));
        step(null);
      }));
      const placedMs = Date.now() - tapped;
      // Замер и то, что взял плеер: озвучка, хост кадра, сколько озвучек (QA-FLAKY-1 просит источник при падении)
      const m = await page.evaluate(() => {
        const r = s => document.querySelector(s).getBoundingClientRect();
        const tab = document.querySelector(".app-tabbar");
        const limit = tab && getComputedStyle(tab).display !== "none" ? tab.getBoundingClientRect().top : innerHeight;
        let frame = "";
        try {
          const u = new URL(document.querySelector(".sp-video iframe")?.getAttribute("src") || "", location.href);
          const doc = u.pathname.match(/^\/player\/documents\/https?\/([^/]+)/);
          frame = u.searchParams.get("url") ? new URL(u.searchParams.get("url")).host : doc ? doc[1] : u.host;
        } catch (_) { /* кадра ещё нет */ }
        return { header: Math.round(r(".app-header").bottom), head: Math.round(r(".sp-head").top), video: Math.round(r(".sp-video").bottom),
          limit: Math.round(limit), toTop: getComputedStyle(document.querySelector("#toTop")).display,
          dub: (document.querySelector(".sp-dub-label")?.textContent || "").trim(), frame,
          dubs: document.querySelectorAll(".sp-dub-item").length };
      });
      await check(page, `landscape ${vp.width}: player head and video fit between the bars`,
        placed && m.head >= m.header - 1 && m.video <= m.limit + 1, JSON.stringify({ ...m, placed, ms: placedMs }));
      await check(page, `landscape ${vp.width}: back-to-top button stays off the video`, m.toTop === "none");
      await shot(page, `landscape-${vp.width}-player`);
      await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(300);
      const tapTrailer = Date.now();
      await page.tap(".title-actions .cinema-trailer-action");
      // Готовность — видео трейлера в экране и стоит два кадра, не дольше 4 с, а не 900 мс (QA-FLAKY-1)
      const shown = await page.evaluate(() => new Promise(done => {
        const start = performance.now();
        const step = prev => requestAnimationFrame(() => requestAnimationFrame(() => {
          const box = document.querySelector(".trailer-video")?.getBoundingClientRect();
          const still = prev && box && Math.abs(box.top - prev.top) < 0.5 && Math.abs(box.bottom - prev.bottom) < 0.5;
          if (still && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight) return done(true);
          return performance.now() - start > 4000 ? done(false) : step(box);
        }));
        step(null);
      }));
      const shownMs = Date.now() - tapTrailer;
      const tv = await page.evaluate(() => {
        const v = document.querySelector(".trailer-video")?.getBoundingClientRect();
        return v ? { top: Math.round(v.top), bottom: Math.round(v.bottom), vh: innerHeight } : null;
      });
      await check(page, `landscape ${vp.width}: trailer video fits the screen`,
        shown && !!tv && tv.top >= 0 && tv.bottom <= tv.vh, JSON.stringify({ ...tv, shown, ms: shownMs }));
      await shot(page, `landscape-${vp.width}-trailer`);
      await ctx.close();
    }
  },
};
