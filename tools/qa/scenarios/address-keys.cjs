/*
 * Сценарий QA «address-keys» — служебные слова и битое %-кодирование в адресе: ?as= на /login и /my/friends, имя жанра
 * в /genre/{id}/{имя}. Ни ошибок страницы, ни «[object Object]», ни текста функции; свои коды и жанры — как раньше.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, accountMocks, check, settle } = require("../lib.cjs");

// Так в тексте выглядят свойства Object.prototype, принятые за свои ключи
const LEAK = /\[object Object\]|\[native code\]|function \w*\(/;
const KEYS = ["__proto__", "toString", "valueOf", "constructor"];

module.exports = {
  // ?as= with a key of Object.prototype — no banner and no page error on /login (guest) and /my/friends (signed in);
  // a real code (denied, other) still shows its text. /genre/1/<key> — the name as typed; /genre/1/%E0%A4 (half a
  // character: decodeURIComponent throws URIError, like «%E0%A4%A»; nginx of the prod answers that one 400 itself, this
  // one reaches the site) — the genre page still draws, the name as typed; /genre/1/Action — «Экшен» as before.
  async addressKeys(browser) {
    const guest = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "ru-RU" });
    const page = await guest.newPage();
    const errors = []; page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
    const open = async (target, path) => {
      errors.length = 0;
      await target.goto(SITE + path, { waitUntil: "domcontentloaded" }); await settle(target, 1000);
      return target.evaluate(() => document.querySelector("#outlet")?.innerText || "");
    };
    const loginBanner = () => page.evaluate(() => [...document.querySelectorAll(".auth-as-error, #avLoginErr:not([hidden])")]
      .map(el => el.textContent.trim()).filter(Boolean).join(" | "));

    for (const key of KEYS) {
      const text = await open(page, `/login?as=${key}`);
      const drawn = !!(await page.$("#avLoginForm, .auth-as"));
      const banner = await loginBanner();
      await check(page, `address-keys: /login?as=${key} — the login page, no banner, no page errors`,
        drawn && !banner && !LEAK.test(text) && !errors.length, `page ${drawn} | banner «${banner}» | errors ${errors.join("; ")}`);
    }
    await open(page, "/login?as=denied");
    const denied = await loginBanner();
    await check(page, "address-keys: /login?as=denied — its banner as before", /^Вход отменён на странице /.test(denied), denied);

    for (const [path, want] of [["/genre/1/constructor", "constructor"], ["/genre/1/__proto__", "__proto__"],
      ["/genre/1/%E0%A4", "%E0%A4"], ["/genre/1/Action", "Экшен"]]) {
      const text = await open(page, path);
      const title = (await page.textContent(".page-head__title", { timeout: 3000 }).catch(() => "")).trim();
      await check(page, `address-keys: ${path} — «Жанр: ${want}», no page errors`,
        title === `Жанр: ${want}` && !LEAK.test(text) && !errors.length, `title «${title}» | errors ${errors.join("; ")}`);
    }
    await guest.close();

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ru-RU" });
    const me = await ctx.newPage();
    me.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
    await accountMocks({ calls: [] })(me);
    const json = (route, body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    await me.route(/\/account\/friends(\?|$)/, route => json(route, { connected: true, total: 0, online: 0, requests: { incoming: 0, outgoing: 0 }, items: [] }));
    await me.route(/\/account\/friends\/requests\?/, route => json(route, { items: [], next_cursor: null, total: 0 }));
    await me.route(/\/account\/friends\/suggestions$/, route => json(route, { items: [] }));
    const notice = () => me.evaluate(() => [...document.querySelectorAll('.friends-page .ed-note--danger[role="alert"]')]
      .map(el => el.textContent.trim()).join(" | "));
    for (const key of KEYS) {
      const text = await open(me, `/my/friends?as=${key}`);
      const drawn = !!(await me.$(".friends-page"));
      const shown = await notice();
      await check(me, `address-keys: /my/friends?as=${key} — the friends page, no notice, no page errors`,
        drawn && !shown && !LEAK.test(text) && !errors.length, `page ${drawn} | notice «${shown}» | errors ${errors.join("; ")}`);
    }
    await open(me, "/my/friends?as=other");
    const other = await notice();
    await check(me, "address-keys: /my/friends?as=other — its notice as before", /сейчас открыт другой аккаунт/.test(other), other);
    await ctx.close();
  },
};
