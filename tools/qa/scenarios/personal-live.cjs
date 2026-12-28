/*
 * Сценарий QA «personal-live» — своя оценка и озвучка, выбранная на тайтле, сразу во всех вкладках. Две вкладки одного
 * человека на странице тайтла без источников, на подменах аккаунта и /ws; сервер подменён: PUT и DELETE оценки, PUT
 * озвучки пишут и шлют кадр «personal» с одной частью во все живые вкладки, как core/functions/personal_live.py.
 * Звёзды, поставленные в одной вкладке, загораются в другой, снятая там оценка гаснет в первой; озвучка из кадра — та,
 * что плеер возьмёт при следующем открытии тайтла; после обрыва связи вкладка перечитывает оценки и озвучки и
 * показывает новое, при первом подключении — нет.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, STATUS, accountMocks, check, shot, settle } = require("../lib.cjs");

const MAL = 52991;
const stars = page => page.evaluate(() => ({ filled: document.querySelectorAll("#avRate .rate-star.filled").length,
  label: document.querySelector("#avRate .rate-label")?.textContent ?? null }));
const shows = (page, label) => page.waitForFunction(text => document.querySelector("#avRate .rate-label")?.textContent === text,
  label, { timeout: 8000 }).then(() => true, () => false);
// Озвучка, выбранная на тайтле, — из того же модуля аккаунта, что у страницы: её берёт плеер (player/dubs.js)
const dubPref = page => page.evaluate(async (id) => {
  const url = performance.getEntriesByType("resource").map(e => e.name).find(n => n.includes("/js/account.js"));
  return (await import(url)).store.getDubPref(id);
}, MAL);
// Признак, а не пауза: спрашивает каждые 100 мс, пока не станет правдой, но не дольше 8 с
async function until(probe) {
  for (const end = Date.now() + 8000; Date.now() < end; await new Promise(r => setTimeout(r, 100))) {
    if (await probe()) return true;
  }
  return false;
}

module.exports = {
  async personalLive(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: "light", locale: "ru-RU" });
    const server = { ratings: {}, dubPrefs: { [MAL]: "anidub" }, writes: [], gets: [] };
    const tabs = [];
    const fanOut = frame => { for (const t of tabs) for (const ws of t.sockets) ws.send(JSON.stringify(frame)); };
    const gets = name => server.gets.filter(g => g.startsWith(`${name} `)).length;

    async function open(name) {
      const page = await ctx.newPage();
      const tab = { name, page, sockets: [], errors: [] };
      tabs.push(tab);
      page.on("pageerror", e => tab.errors.push(String(e.message).slice(0, 200)));
      await accountMocks({ calls: [] })(page);
      await page.route(/\/src\//, route => route.fulfill({ json: [] }));  // страница тайтла без источников
      await page.route(/\/account\/(ratings|dub-prefs)(\/\d+)?(\?|$)/, route => {
        const req = route.request();
        const [, , kind, id] = new URL(req.url()).pathname.split("/");
        if (req.method() === "GET") {
          server.gets.push(`${name} ${kind}`);
          return route.fulfill({ json: kind === "ratings" ? server.ratings : server.dubPrefs });
        }
        const body = JSON.parse(req.postData() || "{}");
        server.writes.push({ tab: name, method: req.method(), kind, id: Number(id), body });
        // Сервер пишет и шлёт полные значения после записи во все вкладки человека, и в ту, что сменила
        if (kind === "dub-prefs") {
          server.dubPrefs[id] = body.dub_norm;
          fanOut({ type: "personal", what: "dub", mal_id: Number(id), dub_norm: body.dub_norm, activity: false });
        } else {
          if (req.method() === "DELETE") delete server.ratings[id]; else server.ratings[id] = body.score;
          fanOut({ type: "personal", what: "rating", mal_id: Number(id), score: server.ratings[id] || 0, activity: true });
        }
        return route.fulfill({ json: { ok: true } });
      });
      await page.routeWebSocket(/\/ws$/, ws => {
        tab.sockets.push(ws);
        ws.onMessage(m => { if (JSON.parse(String(m)).type === "ping") ws.send(JSON.stringify({ type: "pong" })); });
        ws.onClose(() => { tab.sockets = tab.sockets.filter(x => x !== ws); });
        ws.send(JSON.stringify({ type: "hello", user_id: USER.id, status: STATUS }));
      });
      await page.goto(`${SITE}/anime/${MAL}`, { waitUntil: "domcontentloaded" });
      return tab;
    }

    const a = await open("A");
    const b = await open("B");
    for (const t of [a, b]) await t.page.waitForSelector("#avRate .rate-star", { timeout: 15000 }).catch(() => {});
    await settle(a.page, 1500);
    const first = { A: gets("A"), B: gets("B") };
    await check(a.page, "personal live: no re-read on the first connection: each tab read ratings and dubs once",
      first.A === 2 && first.B === 2, JSON.stringify({ first, gets: server.gets }));

    // B ставит 7: в A звёзды загораются сами
    await b.page.click("#avRate .rate-star:nth-child(7)");
    const lit = await shows(a.page, "7 из 10");
    const a1 = await stars(a.page), b1 = await stars(b.page);
    await check(a.page, "personal live: 7 stars set in tab B light up in tab A at once",
      lit && a1.filled === 7 && b1.filled === 7 && b1.label === "7 из 10", JSON.stringify({ a1, b1 }));
    await check(b.page, "personal live: tab B sent one PUT {score: 7}",
      JSON.stringify(server.writes) === JSON.stringify([{ tab: "B", method: "PUT", kind: "ratings", id: MAL, body: { score: 7 } }]),
      JSON.stringify(server.writes));
    await a.page.locator("#avRate").scrollIntoViewIfNeeded();
    await shot(a.page, "personal-live-rating-a");

    // A снимает оценку повторным кликом по той же звезде: в B она гаснет. Мышь из B уходит, как у человека: иначе
    // звёзды, перерисованные под ней, горят подсветкой наведения
    await b.page.mouse.move(0, 0);
    await a.page.click("#avRate .rate-star:nth-child(7)");
    await a.page.mouse.move(0, 0);
    const off = await shows(b.page, "Не оценено");
    const b2 = await stars(b.page);
    await check(b.page, "personal live: the rating cleared in tab A goes out in tab B",
      off && b2.filled === 0 && server.writes.length === 2 && server.writes[1].method === "DELETE",
      JSON.stringify({ b2, writes: server.writes }));

    // Другое устройство выбрало озвучку на тайтле: её возьмёт плеер A при следующем открытии тайтла
    const dubBefore = await dubPref(a.page);
    server.dubPrefs[MAL] = "shiza project";
    fanOut({ type: "personal", what: "dub", mal_id: MAL, dub_norm: "shiza project", activity: false });
    const dubbed = await until(async () => (await dubPref(a.page)) === "shiza project");
    await check(a.page, "personal live: a dub chosen on the title elsewhere is the one tab A's player takes next time; the tab writes nothing",
      dubBefore === "anidub" && dubbed && server.writes.length === 2, JSON.stringify({ dubBefore, dubbed, writes: server.writes.length }));

    // Обрыв у A: пока связи нет, оценку и озвучку сменили (кадр не дошёл); после переподключения A перечитывает обе части
    const before = gets("A");
    for (const ws of [...a.sockets]) ws.close();
    server.ratings[MAL] = 9;
    server.dubPrefs[MAL] = "anilibria";
    const back = await shows(a.page, "9 из 10");
    await settle(a.page, 500);
    const dubBack = await dubPref(a.page);
    await check(a.page, "personal live: after a dropped link the tab re-reads ratings and dubs once and shows the new values",
      back && dubBack === "anilibria" && gets("A") - before === 2 && a.sockets.length === 1,
      JSON.stringify({ before, after: gets("A"), dubBack, sockets: a.sockets.length }));

    const errors = tabs.flatMap(t => t.errors.map(m => `${t.name}: ${m}`));
    await check(null, "personal live: no page errors in any tab", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
