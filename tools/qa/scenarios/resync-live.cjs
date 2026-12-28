/*
 * Сценарий QA «resync-live» — догрузка после обрыва связи (И5): кадры за обрыв не дошли, и вкладка, переподключившись,
 * один раз перечитывает то, что держит и показывает. Вход, соцсеть и /ws подменены. Страница тайтла: при первом
 * подключении ни одного перечитывания; обрыв, и пока связи нет, у этого тайтла другой статус, другая запись списков
 * удалена, у человека другое имя, а друг смотрит этот тайтл. После переподключения имя в шапке, статус в меню списка
 * и «Смотрит сейчас» новые, удалённая запись ушла из store, а каждый GET перечитывания — ровно один раз. Там же
 * (И6): возврат на вкладку после короткого отсутствия — без пинга, после 10 с — пинг, блок «Друзья» не перечитан;
 * кадр friendship — блок перечитан один раз; friend_lists меняет статус друга в блоке, hidden его снимает — без
 * запросов. Затем «Друзья»: второй обрыв, новый друг — его строка появилась, GET /account/friends — один раз.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, STATUS, accountMocks, check, shot, settle } = require("../lib.cjs");
const { routeFetch } = require("../local-names.cjs");

const MAL = 16498, GONE = 1535;  // «Атака титанов» — смотрю и в избранном; «Тетрадь смерти» — в планах
const NEW_NAME = "Зритель после обрыва";
const READS = ["/account/lists", "/account/settings", "/account/privacy", "/account/ratings", "/account/dub-prefs",
  "/account/history", "/auth/me", `/account/friends/title/${MAL}`];
const json = (route, body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const F = (id, name, extra = {}) => ({ id, name, avatar: null, sex: 1, profile_path: `/@friend${id}`,
  social_url: `https://social.test/profile${id}`, verified: false, elite: false, on_asoplay: false, watching: null,
  social: null, last_seen: null, deleted: false, ...extra });
// Признак, а не пауза: спрашивает каждые 100 мс, пока не станет правдой, но не дольше 8 с
async function until(probe) {
  for (const end = Date.now() + 8000; Date.now() < end; await new Promise(r => setTimeout(r, 100))) {
    if (await probe()) return true;
  }
  return false;
}

module.exports = {
  async resyncLive(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: "light",
      locale: "ru-RU" });
    const page = await ctx.newPage();
    const errors = [], gets = [];
    page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
    page.on("request", r => {
      const u = new URL(r.url());
      if (r.method() === "GET" && !u.search) gets.push(u.pathname);
    });
    // События страницы для проверки: av:resync и записи списков, что дошли до экрана (entry null — записи нет)
    await page.addInitScript(() => {
      window.__qa = { resync: 0, lists: [] };
      document.addEventListener("av:resync", () => { window.__qa.resync += 1; });
      window.addEventListener("av:list-updated", e => window.__qa.lists.push(
        { mal: e.detail.mal_id, status: e.detail.entry ? e.detail.entry.status : null }));
    });
    const state = { calls: [] };
    await accountMocks(state)(page);
    const me = { ...USER };
    state.title = { connected: true, total: 1, items: [{ ...F(1, "Сакура Харуно"), now: false, status: "watching" }] };
    state.friends = { connected: true, total: 1, online: 0, requests: { incoming: 0, outgoing: 0 },
      items: [F(1, "Сакура Харуно")] };
    await page.route("**/auth/config", async route => {
      const resp = await routeFetch(route);
      await route.fulfill({ response: resp, json: { ...(await resp.json()), as_login: true,
        as_api_url: "https://social.test/api/v2" } });
    });
    await page.route(/\/auth\/me(\?|$)/, route => json(route, { authenticated: true, user: me }));
    await page.route(/\/src\//, route => route.fulfill({ json: [] }));  // страница тайтла без источников
    await page.route(/\/account\/friends(\?|$)/, route => json(route, state.friends));
    await page.route(/\/account\/friends\/title\/\d+/, route => json(route, state.title));
    await page.route(/\/account\/friends\/requests\?/, route => json(route, { items: [], next_cursor: null, total: 0 }));
    await page.route(/\/account\/friends\/suggestions$/, route => json(route, { items: [] }));
    let sockets = [], pings = 0;
    await page.routeWebSocket(/\/ws$/, ws => {
      sockets.push(ws);
      ws.onMessage(m => {
        if (JSON.parse(String(m)).type === "ping") { pings += 1; ws.send(JSON.stringify({ type: "pong" })); }
      });
      ws.onClose(() => { sockets = sockets.filter(x => x !== ws); });
      ws.send(JSON.stringify({ type: "hello", user_id: USER.id, status: STATUS }));
    });
    const count = (path) => gets.filter(p => p === path).length;
    const counts = () => Object.fromEntries(READS.map(p => [p, count(p)]));
    const qa = () => page.evaluate(() => window.__qa);
    const name = () => page.textContent(".app-user__name").catch(() => null);
    const picker = () => page.textContent("#avListPicker .list-picker-label").catch(() => null);
    const watchingNow = () => page.$$eval("#avTitleFriends .title-friend__status.is-client",
      els => els.map(el => el.textContent.trim())).catch(() => []);
    const drop = () => { for (const ws of [...sockets]) ws.close(); };

    // Страница тайтла: первое подключение — без перечитываний, каждый GET — один раз, при загрузке
    await page.goto(`${SITE}/anime/${MAL}`, { waitUntil: "domcontentloaded" });
    await until(async () => sockets.length > 0 && (await page.$$("#avTitleFriends .title-friend")).length === 1
      && (await picker()) === "Смотрю");
    await settle(page, 1500);
    const c0 = counts(), q0 = await qa();
    await check(page, "resync live: the first connect reads nothing again, each read ran once on load",
      READS.every(p => c0[p] === 1) && q0.resync === 0 && sockets.length === 1, JSON.stringify({ c0, q0 }));

    // Обрыв: пока связи нет — другой статус этого тайтла, другая запись удалена, другое имя, друг смотрит тайтл
    const entry = state.lists.find(l => l.mal_id === MAL);
    Object.assign(entry, { status: "completed", status_source: "user", updated_at: new Date().toISOString() });
    state.lists = state.lists.filter(l => l.mal_id !== GONE);
    me.name = NEW_NAME;
    state.title = { connected: true, total: 1, items: [{ ...F(1, "Сакура Харуно"), now: true, status: "watching" }] };
    drop();
    const back = await until(async () => sockets.length === 1 && (await name()) === NEW_NAME
      && (await picker()) === "Просмотрено" && (await watchingNow()).length === 1);
    await settle(page, 1500);
    const c1 = counts(), q1 = await qa();
    const once = READS.every(p => c1[p] === c0[p] + 1);
    const lists = q1.lists.slice(q0.lists.length);
    await check(page, "resync live: after a dropped link the title page shows the new name, status and friend",
      back && JSON.stringify(await watchingNow()) === JSON.stringify(["Смотрит сейчас"]),
      JSON.stringify({ name: await name(), picker: await picker(), now: await watchingNow() }));
    await check(page, "resync live: each read runs exactly once after the drop, av:resync once",
      once && q1.resync === 1, JSON.stringify({ c0, c1, resync: q1.resync }));
    await check(page, "resync live: the lists take the same path as a frame: the changed entry and the removed one",
      JSON.stringify(lists) === JSON.stringify([{ mal: MAL, status: "completed" }, { mal: GONE, status: null }]),
      JSON.stringify(lists));
    await shot(page, "resync-live-title");

    // Возврат на вкладку: после короткого отсутствия пинга нет, после 10 с — пинг; блок «Друзья» не перечитывается.
    // Безголовый Chrome вкладку не прячет: «скрыта» — подмена visibilityState на document, «видна» — её снятие
    const away = (hidden) => page.evaluate((h) => {
      if (h) Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      else delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    const block = `/account/friends/title/${MAL}`, b0 = count(block), p0 = pings;
    await away(true);
    await away(false);
    await settle(page, 1500);
    const short = pings - p0;
    await away(true);
    await page.waitForTimeout(10_500);  // само отсутствие, а не ожидание результата: условие пинга — от 10 с
    await away(false);
    const pinged = await until(async () => pings > p0 + short);
    await settle(page, 1500);
    await check(page, "resync live: back on the tab: no ping after a short time away, a ping after ten seconds",
      short === 0 && pinged && count(block) === b0,
      JSON.stringify({ short, pings: pings - p0, reads: count(block) - b0 }));

    // Кадры друзей: дружба — блок перечитан один раз (новый друг, тайтл у него в планах); friend_lists — его статус
    // «Просмотрено» без запроса; hidden — он уходит, а смотрящая сейчас остаётся
    const send = (frame) => { for (const ws of sockets) ws.send(JSON.stringify(frame)); };
    const status = (id) => page.textContent(`#avTitleFriends a[href="/@friend${id}"] .title-friend__status`)
      .catch(() => null);
    state.title = { connected: true, total: 2, items: [{ ...F(1, "Сакура Харуно"), now: true, status: "watching" },
      { ...F(2, "Наруто Узумаки"), now: false, status: "planned" }] };
    send({ type: "friendship", user_id: 2, status: "friends" });
    const added = await until(async () => (await status(2)) === "В планах");
    await settle(page, 1500);
    await check(page, "resync live: a friendship frame reads the title block again once",
      added && count(block) === b0 + 1, JSON.stringify({ added, reads: count(block) - b0 }));
    send({ type: "friend_lists", user_id: 2,
      items: [{ mal_id: MAL, status: "completed" }, { mal_id: GONE, status: null }] });
    const moved = await until(async () => (await status(2)) === "Просмотрено");
    send({ type: "friend_lists", user_id: 2, hidden: true });
    send({ type: "friend_lists", user_id: 1, hidden: true });
    const left = await until(async () => (await page.$$("#avTitleFriends .title-friend")).length === 1);
    await settle(page, 1500);
    await check(page, "resync live: friend_lists sets a friend's status in the block, hidden takes it back, no reads",
      moved && left && (await status(1)) === "Смотрит сейчас" && count(block) === b0 + 1,
      JSON.stringify({ moved, left, first: await status(1), reads: count(block) - b0 }));

    // «Друзья»: первое подключение без перечитывания; второй обрыв — новый друг, список перечитан один раз
    await page.goto(`${SITE}/my/friends`, { waitUntil: "domcontentloaded" });
    await until(async () => sockets.length === 1 && (await page.$$(".friends__item")).length === 1);
    await settle(page, 1500);
    const f0 = count("/account/friends");
    state.friends = { connected: true, total: 2, online: 1, requests: { incoming: 0, outgoing: 0 },
      items: [F(1, "Сакура Харуно"), F(2, "Наруто Узумаки", { on_asoplay: true })] };
    drop();
    const friend = await until(async () => sockets.length === 1
      && !!(await page.$('.friends__item[data-user-id="2"]')));
    await settle(page, 1500);
    const f1 = count("/account/friends"), q2 = await qa();
    await check(page, "resync live: «Друзья» read the list again once after a drop, the new friend shows",
      friend && f1 === f0 + 1 && q2.resync === 1, JSON.stringify({ f0, f1, resync: q2.resync }));
    await shot(page, "resync-live-friends");

    await check(null, "resync live: no page errors", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
