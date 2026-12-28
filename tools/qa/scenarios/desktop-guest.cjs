/*
 * Сценарий QA «desktop-guest» — гость на компьютере: главная и карусель, шапка и поиск, каталог и фильтры, тайтл, плеер, вход.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, check, shot, settle, watchConsole } = require("../lib.cjs");
// Части — в подпапке: eddas-qa.cjs делает сценарием каждый ключ файлов из FILES, а части сценариями не будут
const { homeAndCatalog } = require("./desktop-guest/catalog.cjs");
const { titlePage } = require("./desktop-guest/title.cjs");

module.exports = {
  async desktopGuest(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", locale: "ru-RU" });
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
    watchConsole(page, errors, "desktop guest");

    await homeAndCatalog(page);
    await titlePage(page);

    await page.goto(SITE + "/login", { waitUntil: "domcontentloaded" }); await settle(page, 1000);
    // With sign-in through AnimeSocial on, an unknown social state opens the button view first
    if (await page.isVisible('[data-auth-switch="mail"]')) { await page.click('[data-auth-switch="mail"]'); await page.waitForTimeout(200); }
    await page.click("#avPassToggle");
    await check(page, "login: password toggle shows the text", (await page.getAttribute("#avLoginPass", "type")) === "text");
    await page.click("#avPassToggle");
    // The real form would ask the social network and spend its failed-login limit for this address
    await page.route(/\/auth\/login$/, route => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ detail: "invalid credentials" }) }));
    await page.fill("#avLoginInput", "qa-no-such-user@example.test"); await page.fill("#avLoginPass", "wrong-password");
    await page.click(".auth-submit"); await page.waitForTimeout(800);
    await page.unroute(/\/auth\/login$/);
    await check(page, "login: wrong credentials show an error under the form", await page.isVisible("#avLoginErr"), await page.textContent("#avLoginErrText").catch(() => ""));
    await shot(page, "login-error");

    await page.goto(SITE + "/random", { waitUntil: "domcontentloaded" }); await settle(page, 4000);
    await check(page, "random opens a title page", /\/anime\/\d+/.test(page.url()), page.url());

    // Старые закладки: сервер ведёт 301 на новые адреса, гостю дальше — их вход (П12)
    for (const [old, to] of [["/history?from=qa", "my/continue"], ["/favorites", "my/favorites"]]) {
      await page.goto(SITE + old, { waitUntil: "domcontentloaded" }); await settle(page, 1500);
      const path = page.url().replace(SITE, "");
      await check(page, `old bookmark ${old} lands on /${to}`, path.startsWith(`/${to}`) || path.startsWith(`/login?next=/${to}`), path);
    }

    await check(page, "desktop guest: no JS errors", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
