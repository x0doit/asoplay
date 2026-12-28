/*
 * Часть сценария QA «desktop-guest» (scenarios/desktop-guest.cjs): главная и карусель, поиск из шапки, каталог —
 * фильтры, сброс и пейджер. Страницу даёт сценарий, часть идёт по ней дальше.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, check, shot, settle } = require("../../lib.cjs");

module.exports = {
  async homeAndCatalog(page) {
    await page.goto(SITE + "/", { waitUntil: "domcontentloaded" }); await settle(page, 2500);
    const first = await page.textContent(".hero-slide.active .hero-title").catch(() => "");
    await page.click(".hero-nav.next"); await page.waitForTimeout(400);
    const second = await page.textContent(".hero-slide.active .hero-title").catch(() => "");
    await check(page, "home: carousel next changes the slide", first && second && first !== second, `${first} -> ${second}`);
    await check(page, "home: nav marks Главная", await page.$eval('.app-nav [data-nav="home"]', el => el.classList.contains("is-active")));
    await shot(page, "home-desktop");

    await page.fill("#appSearchInput", "наруто"); await page.press("#appSearchInput", "Enter"); await settle(page, 2000);
    await check(page, "header search goes to /catalog?q=", /\/catalog\?q=/.test(page.url()), page.url());
    await check(page, "catalog: results rendered", (await page.$$("#g .av-card")).length > 0);
    await check(page, "catalog: search field keeps the query", (await page.inputValue("#sfQ")) === "наруто");
    await shot(page, "search-results");

    await page.goto(SITE + "/catalog", { waitUntil: "domcontentloaded" }); await settle(page, 1500);
    await page.click("#filterToggle"); await page.waitForTimeout(300);
    await check(page, "catalog: filter panel opens", await page.isVisible("#catalogFilter"));
    await page.waitForSelector("#cfGenres .cf-chip", { timeout: 15000 }).catch(() => {});
    const genresBox = await page.$eval("#cfGenres", el => ({ h: el.clientHeight, sh: el.scrollHeight }));
    await check(page, "catalog: genres scroll inside their box, not a wall of chips", genresBox.h <= 210 && genresBox.sh > genresBox.h, JSON.stringify(genresBox));
    const chips = await page.$$("#cfGenres .cf-chip");
    if (chips[0]) await chips[0].click();
    if (chips[2]) await chips[2].click();
    await check(page, "catalog: chips toggle aria-pressed", (await page.$$eval("#cfGenres .cf-chip[aria-pressed=true]", e => e.length)) === 2);
    await page.selectOption("#cfType", "movie");
    await shot(page, "catalog-filters-open");
    await page.click("#cfApply"); await settle(page, 2500);
    await check(page, "catalog: apply puts type and genres in the URL", /type=movie/.test(page.url()) && /genres=/.test(page.url()), page.url());
    await check(page, "catalog: badge counts the filters", (await page.textContent("#filterCount")).trim() === "2");
    await shot(page, "catalog-filtered");
    const sign = fn => page.waitForFunction(fn, null, { timeout: 10000 }).then(() => true, () => false);  // признак, не время: QA-FLAKY-1
    await page.click("#cfReset");
    await check(page, "catalog: reset clears the URL", await sign(() => location.search === ""), page.url());
    // Ссылка на 2-ю страницу без фильтров: пейджер отфильтрованного списка может ещё стоять в DOM — его ?page=2 не в счёт
    const unfiltered = '#pager a.pager-btn[href*="page=2"]:not([href*="type="]):not([href*="genres="])';
    const pageTwo = await page.waitForSelector(unfiltered, { timeout: 10000 }).catch(() => null);
    if (pageTwo) await pageTwo.click();
    await check(page, "catalog: pager goes to page 2", !!pageTwo
      && await sign(() => /[?&]page=2(&|$)/.test(location.search) && !/[?&](type|genres)=/.test(location.search)), page.url());
    await check(page, "catalog: current page marked", await sign(() => document.querySelector("#pager [aria-current=page]")?.textContent.trim() === "2"));
  },
};
