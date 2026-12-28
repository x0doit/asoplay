/*
 * Сценарий QA «account-deleted-login» — вход человека, который сам удалил аккаунт (В24, СС-44.6): ?as=deleted, форма
 * почты со сроком восстановления, бан по-прежнему «заблокирован», подсказка «Продолжить как» (удалённому — нет) и её
 * кеш после конца сессии. Ответы AsoPlay и соцсети подменены: без входа и без базы.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, check, liveSocket, settle, shot, watchConsole } = require("../lib.cjs");
const { routeFetch } = require("../local-names.cjs");

const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const UNTIL = Date.UTC(2027, 10, 24, 12) / 1000;  // полдень по UTC: 24 ноября в любом часовом поясе страны

module.exports = {
  async accountDeletedLogin(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: "light", locale: "ru-RU" });
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
    watchConsole(page, errors, "account-deleted login");
    let socialUser = null, loginAnswer = null, signedIn = false, asked = 0;
    await page.route("**/auth/config", async route => {
      const resp = await routeFetch(route);
      await route.fulfill({ response: resp, json: { ...(await resp.json()), as_login: true, as_api_url: "https://social.test/api/v2" } });
    });
    await page.route(/\/auth\/me(\?|$)/, route => json(route, signedIn ? { authenticated: true, user: USER } : { authenticated: false, user: null }));
    await page.route(/\/auth\/login$/, route => json(route, loginAnswer.body, loginAnswer.status));
    await page.route("https://social.test/api/v2/auth/web/session", route => {
      asked += 1;
      return route.fulfill({
        status: 200, contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": SITE, "Access-Control-Allow-Credentials": "true" },
        body: JSON.stringify({ ok: true, data: socialUser ? { logged_in: true, user: socialUser } : { logged_in: false } }),
      });
    });
    const live = await liveSocket(page, null);
    await page.goto(SITE + "/login?as=deleted", { waitUntil: "domcontentloaded" }); await settle(page, 1500);
    const asText = (await page.textContent(".auth-as-error").catch(() => "")).trim();
    await check(page, "account-deleted: ?as=deleted names the deletion, not a ban",
      /^Аккаунт удалён в .+\. Его можно восстановить там — потом войдите снова\.$/.test(asText), asText);
    await shot(page, "account-deleted-login-as");

    const submit = async () => {
      await page.goto(SITE + "/login", { waitUntil: "domcontentloaded" }); await settle(page, 1200);
      if (!(await page.isVisible("#avLoginForm"))) await page.click('[data-auth-switch="mail"]');
      await page.fill("#avLoginInput", "qa-deleted@example.test");
      await page.fill("#avLoginPass", "qa-test-password");
      await page.click(".auth-submit"); await page.waitForTimeout(600);
      return (await page.textContent("#avLoginErrText").catch(() => "")).trim();
    };
    loginAnswer = { status: 403, body: { detail: { code: "account_deleted", restore_until: UNTIL } } };
    const deletedText = await submit();
    await check(page, "account-deleted: the mail form tells until when the account can be restored",
      /^Аккаунт удалён\. До 24 ноября 2027 его можно восстановить в .+ — потом войдите снова\.$/.test(deletedText), deletedText);
    await shot(page, "account-deleted-login-mail");
    loginAnswer = { status: 403, body: { detail: "account is blocked" } };
    const bannedText = await submit();
    await check(page, "account-deleted: a ban still says «Аккаунт заблокирован.»", bannedText === "Аккаунт заблокирован.", bannedText);

    // «Продолжить как»: вошедшему в удалённый аккаунт подсказки нет, обычному — есть
    for (const [deleted, expect] of [[true, false], [false, true]]) {
      socialUser = { id: 66, first_name: "Юки", last_name: "Сато", avatar: null, deleted };
      await page.evaluate(() => localStorage.removeItem("av_as_hint_dismissed"));
      await page.goto(SITE + "/", { waitUntil: "domcontentloaded" }); await settle(page, 2000);
      await check(page, `account-deleted: «Продолжить как» ${deleted ? "hidden for a deleted account" : "still offered to others"}`,
        !!(await page.$(".as-hint")) === expect);
    }

    // Кеш «Продолжить как»: соцсеть сказала «вошёл Юки», он вошёл формой почты, потом вход закрыли (удалил аккаунт) —
    // /login спрашивает соцсеть заново, а не показывает прежний ответ
    socialUser = { id: 66, first_name: "Юки", last_name: "Сато", avatar: null };
    await page.goto(SITE + "/login", { waitUntil: "domcontentloaded" }); await settle(page, 1500);
    const askedBefore = asked;
    const known = (await page.textContent(".auth-as").catch(() => "")).trim();
    loginAnswer = { status: 200, body: { ok: true, user: USER } };
    signedIn = true;
    live.user = USER.id;
    await page.click('[data-auth-switch="mail"]');
    await page.fill("#avLoginInput", "qa-deleted@example.test");
    await page.fill("#avLoginPass", "qa-test-password");
    await page.click(".auth-submit"); await settle(page, 1500);
    socialUser = null;
    signedIn = false;
    live.user = null;
    for (const ws of live.sockets) await ws.close({ code: 4001, reason: "account_deleted" });
    await settle(page, 1500);
    await page.click(".gone-overlay button.ed-btn--primary").catch(() => {});
    await page.locator('header a[href^="/login"]').first().click(); await settle(page, 1500);
    const label = (await page.textContent(".auth-as").catch(() => "")).trim();
    await check(page, "account-deleted: after the session ends /login asks the social network again",
      /Продолжить как Юки Сато/.test(known) && asked > askedBefore && !/Продолжить как/.test(label),
      JSON.stringify({ known, label, asked, askedBefore }));
    await check(page, "account-deleted login: no JS errors", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
