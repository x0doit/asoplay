/*
 * Сценарий QA «settings-live» — свои настройки сразу во всех вкладках. Вкладки одного человека на подменах аккаунта
 * и /ws; сервер подменён: PUT меняет только присланные поля и шлёт кадр «settings» с полными значениями во все живые
 * вкладки, как core/functions/realtime.py (account_changed). Смена приватности в одной вкладке перекрашивает
 * «Конфиденциальность» в другой на месте; вкладка, пропустившая кадр, шлёт ровно своё поле и не возвращает чужое;
 * кадр с настройками перекрашивает «Добавлять…» и любимую озвучку, снимает галочку автоперехода под плеером; после
 * обрыва связи вкладка перечитывает настройки и приватность, при первом подключении — нет.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, STATUS, accountMocks, check, shot, settle } = require("../lib.cjs");

const PRIVACY_IDS = { lists: "#avHideListsToggle", activity: "#avHideActivityToggle", presence: "#avShowPresenceToggle",
  watching: "#avShowWatchingToggle" };
const privacyView = page => page.evaluate((ids) => {
  const out = {};
  for (const [key, sel] of Object.entries(ids)) out[key] = document.querySelector(sel)?.checked ?? null;
  out.watchingLocked = document.querySelector(ids.watching)?.disabled ?? null;
  return out;
}, PRIVACY_IDS);
const generalView = page => page.evaluate(() => ({ autoAdd: document.querySelector("#avAutoAddToggle")?.checked ?? null,
  fav: document.querySelector("#avFavDubValue")?.textContent ?? null, reset: !document.querySelector("#avFavDubReset")?.hidden }));
const waitFor = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 8000 }).then(() => true, () => false);

module.exports = {
  async settingsLive(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: "light", locale: "ru-RU" });
    // Раздел «Присутствие» виден только с as_login (как в friends.cjs)
    await ctx.route("**/auth/config", async route => {
      const resp = await route.fetch();
      await route.fulfill({ response: resp, json: { ...(await resp.json()), as_login: true } });
    });
    const server = { settings: { autonext: true, auto_add_lists: true, extra: {}, favorite_dub: "" },
      privacy: { hide_lists: false, hide_activity: false, hide_presence: false, show_watching: true }, puts: [], gets: [] };
    const tabs = [];
    const frameOf = kind => ({ type: "settings", [kind]: kind === "privacy" ? { ...server.privacy }
      : { autonext: server.settings.autonext, auto_add_lists: server.settings.auto_add_lists, favorite_dub: server.settings.favorite_dub } });
    const fanOut = frame => { for (const t of tabs) if (!t.deaf) for (const ws of t.sockets) ws.send(JSON.stringify(frame)); };
    const gets = name => server.gets.filter(g => g.startsWith(`${name} `)).length;

    // Вкладка name на path; deaf — кадры «settings» до неё не доходят (как до вкладки, пропустившей их)
    async function open(name, path, { deaf = false, setup = null } = {}) {
      const page = await ctx.newPage();
      const tab = { name, page, deaf, sockets: [], errors: [] };
      tabs.push(tab);
      page.on("pageerror", e => tab.errors.push(String(e.message).slice(0, 200)));
      await accountMocks({ calls: [] })(page);
      await page.route(/\/account\/(settings|privacy)(\?|$)/, route => {
        const req = route.request();
        const kind = req.url().includes("/privacy") ? "privacy" : "settings";
        if (req.method() !== "PUT") {
          server.gets.push(`${name} ${kind}`);
          return route.fulfill({ json: server[kind] });
        }
        const body = JSON.parse(req.postData() || "{}");
        server.puts.push({ tab: name, kind, body });
        Object.assign(server[kind], body);  // сервер меняет только присланное (settings.py)
        fanOut(frameOf(kind));  // и шлёт кадр во все вкладки человека
        return route.fulfill({ json: kind === "privacy" ? server.privacy : { ok: true } });
      });
      await page.routeWebSocket(/\/ws$/, ws => {
        tab.sockets.push(ws);
        ws.onMessage(m => { if (JSON.parse(String(m)).type === "ping") ws.send(JSON.stringify({ type: "pong" })); });
        ws.onClose(() => { tab.sockets = tab.sockets.filter(x => x !== ws); });
        ws.send(JSON.stringify({ type: "hello", user_id: USER.id, status: STATUS }));
      });
      await setup?.(page);
      await page.goto(SITE + path, { waitUntil: "domcontentloaded" });
      return tab;
    }

    const a = await open("A", "/my/settings/privacy");
    const b = await open("B", "/my/settings/privacy");
    const c = await open("C", "/my/settings/privacy", { deaf: true });
    const d = await open("D", "/my/settings");
    // Страница тайтла без источников: нужна только галочка автоперехода под плеером
    const e = await open("E", "/anime/52991", { setup: page => page.route(/\/src\//, route => route.fulfill({ json: [] })) });
    for (const t of [a, b, c]) await t.page.waitForSelector(PRIVACY_IDS.presence, { timeout: 15000 }).catch(() => {});
    await d.page.waitForSelector("#avFavDubPick", { timeout: 15000 }).catch(() => {});
    await e.page.waitForSelector("#avAutoNext", { timeout: 15000 }).catch(() => {});
    await settle(a.page, 1500);
    const first = Object.fromEntries(tabs.map(t => [t.name, gets(t.name)]));
    await check(a.page, "settings live: no re-read on the first connection: each tab read settings and privacy once",
      Object.values(first).every(n => n === 2), JSON.stringify({ first, gets: server.gets }));

    // A скрывает присутствие: B перекрашивается сама, на месте
    await b.page.evaluate(sel => { document.querySelector(sel).dataset.qaMark = "1"; }, PRIVACY_IDS.presence);
    await a.page.click(PRIVACY_IDS.presence);
    await waitFor(b.page, sel => !document.querySelector(sel)?.checked, PRIVACY_IDS.presence);
    const b1 = await privacyView(b.page);
    await check(a.page, "settings live: tab A sent only {hide_presence: true}",
      JSON.stringify(server.puts) === JSON.stringify([{ tab: "A", kind: "privacy", body: { hide_presence: true } }]), JSON.stringify(server.puts));
    await check(b.page, "settings live: presence hidden in tab A shows in tab B at once, «что я смотрю» off and locked",
      b1.presence === false && b1.watching === false && b1.watchingLocked === true && b1.lists === false, JSON.stringify(b1));
    await check(b.page, "settings live: tab B repainted in place, the same nodes",
      await b.page.evaluate(sel => document.querySelector(sel)?.dataset.qaMark === "1", PRIVACY_IDS.presence));
    await settle(b.page, 400);  // переключатели доезжают (переход CSS)
    await shot(b.page, "settings-live-privacy-b");

    // C кадра не получила: её «Скрыть мои списки» уходит одним полем, скрытое присутствие остаётся
    const c1 = await privacyView(c.page);
    await c.page.click(PRIVACY_IDS.lists);
    await waitFor(a.page, sel => document.querySelector(sel)?.checked, PRIVACY_IDS.lists);
    await check(c.page, "settings live: a tab that missed the frame sends exactly {hide_lists: true}, presence stays hidden",
      c1.presence === true && JSON.stringify(server.puts.at(-1)) === JSON.stringify({ tab: "C", kind: "privacy", body: { hide_lists: true } })
      && server.privacy.hide_presence === true, JSON.stringify({ c1, puts: server.puts, privacy: server.privacy }));
    const a2 = await privacyView(a.page), b2 = await privacyView(b.page);
    await check(a.page, "settings live: C's change reaches A and B", a2.lists === true && b2.lists === true && a2.presence === false,
      JSON.stringify({ a2, b2 }));

    // Другое устройство: кадр с настройками перекрашивает «Общие» в D и галочку под плеером в E
    Object.assign(server.settings, { autonext: false, auto_add_lists: false, favorite_dub: "AniLibria" });
    fanOut(frameOf("settings"));
    await waitFor(d.page, () => document.querySelector("#avFavDubValue")?.textContent === "AniLibria");
    await waitFor(e.page, () => document.querySelector("#avAutoNext")?.checked === false);
    const d1 = await generalView(d.page);
    await check(d.page, "settings live: a settings frame repaints «Добавлять…» and the favourite dub in place",
      d1.autoAdd === false && d1.fav === "AniLibria" && d1.reset === true, JSON.stringify(d1));
    await settle(d.page, 400);
    await shot(d.page, "settings-live-general-d");
    Object.assign(server.settings, { autonext: true });
    fanOut(frameOf("settings"));
    const on = await waitFor(e.page, () => document.querySelector("#avAutoNext")?.checked === true);
    Object.assign(server.settings, { autonext: false });
    fanOut(frameOf("settings"));
    const off = await waitFor(e.page, () => document.querySelector("#avAutoNext")?.checked === false);
    await check(e.page, "settings live: the auto-next box under the player follows the frames both ways", on && off);

    // Обрыв у D: пока связи нет, настройку сменили (кадр не дошёл); после переподключения D перечитывает обе части
    const before = gets("D");
    Object.assign(server.settings, { auto_add_lists: true });
    for (const ws of [...d.sockets]) ws.close();
    const back = await waitFor(d.page, () => document.querySelector("#avAutoAddToggle")?.checked === true);
    await settle(d.page, 500);
    await check(d.page, "settings live: after a dropped link the tab re-reads settings and privacy once and shows the new value",
      back && gets("D") - before === 2 && d.sockets.length === 1, JSON.stringify({ before, after: gets("D"), sockets: d.sockets.length }));

    const errors = tabs.flatMap(t => t.errors.map(m => `${t.name}: ${m}`));
    await check(null, "settings live: no page errors in any tab", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
