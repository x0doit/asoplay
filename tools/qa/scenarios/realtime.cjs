/*
 * Сценарий QA «realtime» — вкладка не опрашивает /health: состояние сервера приходит по живому соединению; кадр
 * «lists» (правило 30 дней) сразу перекрашивает список на странице тайтла; кадр «me» (имя, адрес страницы или аватар
 * сменились в соцсети) сразу меняет шапку и «Настройки → Аккаунт», а профиль при недоступной соцсети — «временно
 * недоступен», а не «не найден».
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, STATUS, accountMocks, check, liveSocket, settle } = require("../lib.cjs");

module.exports = {
  // The tab no longer asks /health every 30 seconds: the server status comes over the live connection
  async realtime(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ru-RU" });
    const page = await ctx.newPage();
    const health = [];
    page.on("request", r => { if (new URL(r.url()).pathname === "/health") health.push(r.url()); });
    await page.routeWebSocket(/\/ws$/, ws => {
      ws.onMessage(m => { if (JSON.parse(String(m)).type === "ping") ws.send(JSON.stringify({ type: "pong" })); });
      ws.send(JSON.stringify({ type: "hello", user_id: null, status: STATUS }));
    });
    await page.clock.install();
    await page.goto(SITE + "/catalog", { waitUntil: "domcontentloaded" }); await settle(page, 1500);
    const atBoot = health.length;
    await page.clock.runFor(95_000);
    await page.waitForTimeout(500);
    await check(page, "realtime: one /health at boot and no polling after", atBoot === 1 && health.length === 1, `${atBoot} → ${health.length}`);
    await ctx.close();

    // Правило 30 дней перенесло тайтл, пока страница открыта: кадр «lists» по /ws — и список уже «Брошено» (авто)
    const signed = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ru-RU" });
    const title = await signed.newPage();
    await accountMocks({ calls: [] })(title);
    const sockets = [];
    await title.routeWebSocket(/\/ws$/, ws => {
      sockets.push(ws);
      ws.onMessage(m => { if (JSON.parse(String(m)).type === "ping") ws.send(JSON.stringify({ type: "pong" })); });
      ws.send(JSON.stringify({ type: "hello", user_id: USER.id, status: STATUS }));
    });
    await title.goto(SITE + "/anime/16498", { waitUntil: "domcontentloaded" }); await settle(title, 5000);
    const label = async () => (await title.textContent(".list-picker-label")).trim();
    const before = await label();
    const moved = { mal_id: 16498, status: "dropped", status_source: "auto", is_favorite: true, title: "Атака титанов",
      poster_url: "", added_at: "2026-09-01T12:00:00", updated_at: "2026-10-31T04:00:00" };
    for (const ws of sockets) ws.send(JSON.stringify({ type: "lists", items: [moved] }));
    await title.waitForTimeout(300);
    await check(title, "realtime: a «lists» frame repaints the title's list at once, marked auto",
      before === "Смотрю" && await label() === "Брошено" && await title.isVisible(".list-picker-auto"), `${before} → ${await label()}`);
    await signed.close();
  },

  // Человек сменил имя и адрес страницы в соцсети: кадр «me» по /ws — шапка и «Настройки → Аккаунт» сразу, без
  // перезагрузки; кадр о другом человеке не меняет ничего. Профиль при недоступной соцсети (503) — «временно недоступен»
  async me(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ru-RU" });
    const page = await ctx.newPage();
    await accountMocks({ calls: [] })(page);
    const live = await liveSocket(page, USER.id);
    await page.goto(SITE + "/my/settings", { waitUntil: "domcontentloaded" }); await settle(page, 1500);
    const header = async () => (await page.textContent("#avAccountBtn .app-user__name")).trim();
    const account = async () => (await page.textContent("#avSetAccountKv")).replace(/\s+/g, " ").trim();
    const before = await header();
    const renamed = { ...USER, name: "Сакура Харуно", alias: "qa-renamed", handle: "qa-renamed", profile_path: "/@qa-renamed" };
    const send = (frame) => live.sockets.forEach(ws => ws.send(JSON.stringify(frame)));
    send({ type: "me", user: { ...renamed, id: USER.id + 1, name: "Чужой человек" } });
    await page.waitForTimeout(300);
    await check(page, "me: a frame about someone else changes nothing", await header() === before, await header());
    send({ type: "me", user: renamed });
    await page.waitForTimeout(300);
    await check(page, "me: the header shows the new name at once", await header() === "Сакура Харуно", `${before} → ${await header()}`);
    const kv = await account();
    await check(page, "me: Settings → Account shows the new name, address and e-mail",
      kv.includes("Сакура Харуно") && kv.includes("@qa-renamed") && kv.includes(USER.email), kv);
    await check(page, "me: «Мой профиль» leads to the new address",
      (await page.$$('[data-nav="profile"][href="/@qa-renamed"]')).length > 0);
    await page.route(/\/profile\/nobody-down\//, r => r.fulfill({ status: 503, contentType: "application/json",
      body: JSON.stringify({ detail: "social_unavailable" }) }));
    await page.goto(SITE + "/@nobody-down", { waitUntil: "domcontentloaded" }); await settle(page, 1200);
    const text = (await page.textContent("#outlet")).replace(/\s+/g, " ");
    await check(page, "profile: the social network down reads «временно недоступен», not «не найден»",
      text.includes("Профиль временно недоступен") && !text.includes("Профиль не найден"), text.slice(0, 120));
    await ctx.close();
  },
};
