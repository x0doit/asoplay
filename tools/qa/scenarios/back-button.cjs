/*
 * Сценарий QA «backButton» — «Назад» после переходов, которые делает сам сайт, а не человек. Каждый такой переход
 * заменяет запись истории, поэтому «Назад» ведёт на страницу, откуда человек пришёл, а не туда, откуда сайт снова
 * увёл бы вперёд:
 * - старый адрес (/favorites) и личный раздел у гостя (/my/continue) — гость оказывается на /login?next=…;
 * - /random — на выбранный тайтл;
 * - вход с /login?next=… — на страницу из next;
 * - /login у вошедшего — страница входа без перехода.
 * Все переходы — ссылками внутри страницы, как у человека; вход подменён (без настоящей соцсети).
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, check, accountMocks, settle, watchConsole } = require("../lib.cjs");

// Адрес — из самой страницы: page.url() и waitForURL отстают от замены записи (history.replaceState)
const path = page => page.evaluate(() => location.pathname + location.search);
const reach = (page, re, ms) => page.waitForFunction(src => new RegExp(src).test(location.pathname + location.search),
  re.source, { timeout: ms }).then(() => true, () => false);
// Ссылка href внутри страницы и щелчок по ней — переход через перехват ссылок роутера, как у человека
async function follow(page, href) {
  await page.evaluate((h) => {
    const a = Object.assign(document.createElement("a"), { href: h, id: "qaLink", textContent: "QA" });
    document.querySelector("#qaLink")?.remove();
    document.body.append(a);
  }, href);
  await page.click("#qaLink");
}
// Назад и ждать, пока роутер дорисует страницу; адрес после
async function back(page) {
  await page.goBack().catch(() => {});
  await settle(page, 1500);
  return await path(page);
}

async function open(browser, { signedIn = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", locale: "ru-RU" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
  watchConsole(page, errors, "backButton");
  const state = { calls: [], signedIn };
  await accountMocks(state)(page);
  // /auth/me — гость, пока не вошёл; вход — подменённый ответ (настоящую соцсеть не спрашиваем)
  await page.route(/\/auth\/me(\?|$)/, r => r.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify(state.signedIn ? { authenticated: true, user: USER } : { authenticated: false, user: null }) }));
  await page.route(/\/auth\/login$/, r => { state.signedIn = true;
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, user: USER }) }); });
  await page.goto(SITE + "/top", { waitUntil: "domcontentloaded" });
  await settle(page, 2500);
  return { ctx, page, errors, state };
}

module.exports = {
  async backButton(browser) {
    // Гость: старый адрес и личный раздел ведут ко входу; «Назад» — на /top
    let t = await open(browser);
    for (const href of ["/favorites", "/my/continue"]) {
      await follow(t.page, href); await settle(t.page, 2500);
      const at = await path(t.page);
      const back1 = await back(t.page);
      await check(t.page, `backButton: guest ${href} → ${at}, back returns to /top`, at.startsWith("/login?next=/my/") && back1 === "/top",
        `${at} → back → ${back1}`);
    }
    // /random — на выбранный тайтл; «Назад» — на /top, а не снова на /random
    await follow(t.page, "/random");
    await reach(t.page, /^\/anime\/\d+/, 30000);
    const picked = await path(t.page);
    const fromRandom = await back(t.page);
    await check(t.page, "backButton: /random → a title, back returns to /top", /^\/anime\/\d+/.test(picked) && fromRandom === "/top",
      `${picked} → back → ${fromRandom}`);
    await check(t.page, "backButton: no page errors as a guest", !t.errors.length, t.errors.join(" | "));
    await t.ctx.close();

    // Вход: /top → /login?next=/my/favorites → вход → /my/favorites; «Назад» — на /top, а не на /login
    t = await open(browser);
    await follow(t.page, "/login?next=/my/favorites"); await settle(t.page, 2000);
    if (await t.page.isVisible('[data-auth-switch="mail"]')) { await t.page.click('[data-auth-switch="mail"]'); await t.page.waitForTimeout(200); }
    await t.page.fill("#avLoginInput", "qa-viewer@example.test"); await t.page.fill("#avLoginPass", "qa-password");
    await t.page.click(".auth-submit");
    await reach(t.page, /^\/my\/favorites$/, 15000);
    const landed = await path(t.page);
    const afterLogin = await back(t.page);
    await check(t.page, "backButton: sign-in lands on next, back returns to /top, not /login", landed === "/my/favorites" && afterLogin === "/top",
      `${landed} → back → ${afterLogin}`);
    await check(t.page, "backButton: no page errors around sign-in", !t.errors.length, t.errors.join(" | "));
    await t.ctx.close();

    // Вошедший открыл /login: страница входа без перехода; «Назад» — на /top
    t = await open(browser, { signedIn: true });
    await follow(t.page, "/login"); await settle(t.page, 2000);
    const atLogin = await path(t.page);
    const fromLogin = await back(t.page);
    await check(t.page, "backButton: /login when signed in stays put, back returns to /top", atLogin === "/login" && fromLogin === "/top",
      `${atLogin} → back → ${fromLogin}`);
    await check(t.page, "backButton: no page errors when signed in", !t.errors.length, t.errors.join(" | "));
    await t.ctx.close();
  },
};
