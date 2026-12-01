/*
 * Сценарий QA «friends-paths» — пути страницы друзей, которых не проходит «friends»: «Отклонить» заявку, клик мимо «⋯»
 * и перечитка списка, когда на вкладку вернулись позже FRIENDS_STALE.
 *
 * Автор: Чепела Даниил Максимович.
 */
const { SITE, USER, accountMocks, check, liveSocket, settle, watchConsole } = require("../lib.cjs");
const { routeFetch } = require("../local-names.cjs");

module.exports = {
  // «Отклонить» drops the request and lowers the counter without re-reading the friends (unlike «Принять»); a click
  // outside closes «⋯»; coming back to the tab later than FRIENDS_STALE re-reads the list, earlier does not.
  async friendsPaths(browser) {
    const F = (id, name) => ({ id, name, avatar: null, sex: 1, profile_path: `/@friend${id}`, social_url: `https://social.test/profile${id}`,
      verified: false, elite: false, on_asoplay: false, watching: null, social: null, last_seen: null });
    const state = { calls: [], actions: [], incoming: [F(43, "Шино Абураме"), F(44, "Ханаби Хьюга")],
      friends: { connected: true, total: 2, online: 0, requests: { incoming: 2, outgoing: 0 }, items: [F(1, "Сакура Харуно"), F(2, "Наруто Узумаки")] } };
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ru-RU" });
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
    watchConsole(page, errors, "friends-paths");
    await accountMocks(state)(page);
    const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    await page.route("**/auth/config", async route => {
      const resp = await routeFetch(route);
      await route.fulfill({ response: resp, json: { ...(await resp.json()), as_login: true, as_api_url: "https://social.test/api/v2" } });
    });
    await page.route(/\/account\/friends(\?|$)/, route => { state.calls.push("GET /account/friends"); return json(route, state.friends); });
    await page.route(/\/account\/friends\/requests\?type=(incoming|outgoing)/, route => {
      const items = new URL(route.request().url()).searchParams.get("type") === "incoming" ? state.incoming : [];
      return json(route, { items, next_cursor: null, total: items.length });
    });
    await page.route(/\/account\/friends\/suggestions$/, route => json(route, { items: [] }));
    await page.route(/\/account\/friends\/\d+(\/accept|\/decline)?$/, route => {
      const url = new URL(route.request().url());
      state.actions.push(`${route.request().method()} ${url.pathname}`);
      state.incoming = state.incoming.filter(u => !url.pathname.startsWith(`/account/friends/${u.id}/`));
      return json(route, { status: "none", friends_count: 2, friend_requests: state.incoming.length });
    });
    await liveSocket(page, USER.id);
    const loads = () => state.calls.filter(c => c === "GET /account/friends").length;

    await page.goto(SITE + "/my/friends", { waitUntil: "domcontentloaded" }); await settle(page, 1200);
    await page.click('[data-filter="incoming"]');
    await page.waitForSelector('[data-friend-decline="43"]', { timeout: 5000 }).catch(() => {});
    const counted = await page.textContent('[data-count="incoming"]');
    const before = loads();
    await page.click('[data-friend-decline="43"]', { timeout: 5000 }).catch(() => {});
    // Строка уходит после ответа POST и перерисовки — ждём признак со строгим пределом, затем окно для «не перечитан»
    const gone = await page.waitForSelector('[data-friend-decline="43"]', { state: "detached", timeout: 5000 }).then(() => true, () => false);
    await page.waitForTimeout(400);
    const after = { counted: await page.textContent('[data-count="incoming"]'), gone, left: !!(await page.$('[data-friend-decline="44"]')),
      reads: loads() - before };
    await check(page, "friends-paths: «Отклонить» drops the request and lowers the counter, the friends are not re-read",
      state.actions.join() === "POST /account/friends/43/decline" && counted === "2" && after.counted === "1" && after.gone && after.left && !after.reads,
      JSON.stringify({ actions: state.actions, counted, after }));

    await page.click('[data-filter="all"]'); await page.waitForTimeout(200);
    await page.click('.friends__item[data-user-id="2"] [data-friend-menu]'); await page.waitForTimeout(150);
    const opened = !!(await page.$(".friends__menu:not([hidden])"));
    await page.click(".friends-page .page-head__title"); await page.waitForTimeout(150);
    await check(page, "friends-paths: a click outside closes «⋯»", opened && !(await page.$(".friends__menu:not([hidden])")), `opened ${opened}`);

    // Сценарий о самом времени: часы страницы уходят вперёд, иначе пришлось бы ждать FRIENDS_STALE (60 с) по-настоящему
    const back = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const quiet = loads();
    await back(); await page.waitForTimeout(400);                     // раньше FRIENDS_STALE запроса нет — окно
    const early = loads() - quiet;
    await page.evaluate(() => { const real = Date.now; Date.now = () => real.call(Date) + 61_000; });
    await back();
    // Поздний GET — ждём признак (опрос, предел 5 с), затем 400 мс: запрос ровно один
    for (const until = Date.now() + 5000; loads() - quiet < 1 && Date.now() < until;) await page.waitForTimeout(50);
    await page.waitForTimeout(400);
    await check(page, "friends-paths: back on the tab after FRIENDS_STALE re-reads the friends, earlier does not",
      early === 0 && loads() - quiet === 1, JSON.stringify({ early, late: loads() - quiet - early }));
    await check(page, "friends-paths: no JS errors", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
