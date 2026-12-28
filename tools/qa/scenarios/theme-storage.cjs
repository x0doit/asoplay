/*
 * Сценарий QA «theme-storage» — гость на компьютере в светлой ОС: цветовая тема без выбора и с сохранённым выбором
 * (as-theme) — пустое хранилище, system, light, чужое значение, закрытое хранилище.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, check, shot, settle } = require("../lib.cjs");

module.exports = {
  /** Тема без выбора и с сохранённым выбором (as-theme), гостем на главной в светлой ОС:
   *  - пустое хранилище — тёмная без вспышки светлого, обе meta тёмные;
   *  - system — атрибута нет, тема идёт за media;
   *  - light — светлая;
   *  - чужое значение (toString из прототипа) — тёмная, подпись «Тёмная»;
   *  - хранилище закрыто — тёмная. Перед закрытием туда кладётся light: незакрытое хранилище дало бы светлую.
   *    Ошибки страницы при закрытом хранилище — всегда в отчёте. */
  async themeStorage(browser) {
    const DARK = "#1b2532", LIGHT = "#ffffff";
    const open = async (store) => {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", locale: "ru-RU" });
      await ctx.addInitScript(store => {
        window.__themeLog = [];  // every value data-theme took while the page started
        new MutationObserver(() => window.__themeLog.push(document.documentElement.getAttribute("data-theme")))
          .observe(document, { subtree: true, attributes: true, attributeFilter: ["data-theme"] });
        if (store === "closed") {
          try { localStorage.setItem("as-theme", "light"); } catch (_) {}  // shows light if closing below fails
          Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("closed", "SecurityError"); } });
        } else if (store) localStorage.setItem("as-theme", store);
      }, store);
      const page = await ctx.newPage();
      const errors = []; page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
      const response = await page.goto(SITE + "/", { waitUntil: "domcontentloaded" });
      await settle(page, 1000);
      return { ctx, page, errors, markup: await response.text() };
    };
    const look = page => page.evaluate(() => ({
      attr: document.documentElement.getAttribute("data-theme"),
      metas: [...document.querySelectorAll('meta[name="theme-color"]')].map(m => m.content),
      labels: [...document.querySelectorAll("[data-theme-label]")].map(el => el.textContent.trim()),
      log: window.__themeLog,
      colors: [getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor,
               getComputedStyle(document.body).color].join(" "),
    }));

    let { ctx, page, errors, markup } = await open(null);
    let s = await look(page);
    await check(page, "theme: empty storage — dark in the markup, never light on the way, both metas dark",
      /<html lang="ru" data-theme="dark">/.test(markup) && s.attr === "dark" && s.log.length > 0 && s.log.every(v => v === "dark")
      && s.metas.length === 2 && s.metas.every(c => c === DARK), JSON.stringify(s));
    await shot(page, "theme-default-dark");
    await ctx.close();

    ({ ctx, page } = await open("system"));
    s = await look(page);
    await page.emulateMedia({ colorScheme: "dark" }); await page.waitForTimeout(300);
    const osDark = await look(page);
    await check(page, "theme: saved system — no attribute, follows the OS, each meta by its media",
      s.attr === null && osDark.attr === null && s.colors !== osDark.colors && s.metas.join() === `${LIGHT},${DARK}`,
      JSON.stringify({ light: s, dark: osDark }));
    await ctx.close();

    ({ ctx, page } = await open("light"));
    s = await look(page);
    await check(page, "theme: saved light — light, both metas light", s.attr === "light" && s.metas.every(c => c === LIGHT), JSON.stringify(s));
    await ctx.close();

    ({ ctx, page } = await open("toString"));
    s = await look(page);
    await check(page, "theme: unknown value (toString) — dark, both metas dark, label «Тёмная»",
      s.attr === "dark" && s.metas.every(c => c === DARK) && s.labels.length > 0 && s.labels.every(l => l === "Тёмная"),
      JSON.stringify(s));
    await ctx.close();

    ({ ctx, page, errors } = await open("closed"));
    s = await look(page);
    const closed = await page.evaluate(() => { try { void window.localStorage; return false; } catch (_) { return true; } });
    await check(page, "theme: closed storage (light saved before closing) — dark, both metas dark",
      s.attr === "dark" && s.metas.every(c => c === DARK),
      `${JSON.stringify(s)} | closed ${closed} | page errors: ${errors.length}${errors.length ? " — " + errors.join(" | ") : ""}`);
    await ctx.close();
  },
};
