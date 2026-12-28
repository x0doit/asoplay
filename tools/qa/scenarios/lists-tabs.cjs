/*
 * Сценарий QA «lists-tabs» — ручные смены списков и избранного сразу во всех вкладках. Четыре вкладки одного человека
 * на подменах аккаунта и /ws: A и B — страница тайтла без источников, C — «Избранное», D — «Списки → Смотрю». Сервер
 * подменён: PUT статуса и избранного пишет запись и шлёт её кадром «lists» во все живые вкладки, и в ту, что сменила,
 * как core/api/sections/lists/entries.py. Избранное из A загорается в B и встаёт первым в C; статус из A — в меню
 * B и первой карточкой в D; перенос, сделанный в самой D, даёт её вкладкам числа сервера (свой кадр не удваивает их),
 * а избранный тайтл с новой записью поднимается в C наверх; снятое в A избранное уходит из C.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, STATUS, accountMocks, check, shot, settle } = require("../lib.cjs");

const MAL = 52991;
// Признак, а не пауза: спрашивает каждые 100 мс, пока не станет правдой, но не дольше 8 с
async function until(probe) {
  for (const end = Date.now() + 8000; Date.now() < end; await new Promise(r => setTimeout(r, 100))) {
    if (await probe()) return true;
  }
  return false;
}
const favOn = page => page.$eval("#avFavBtn", el => el.classList.contains("is-fav")).catch(() => null);
const pickerLabel = page => page.textContent("#avListPicker .list-picker-label").catch(() => null);
const favCards = page => page.$$eval("#avFavGrid .av-card", els => els.map(e => Number(e.dataset.mal)));
const favSub = page => page.textContent("#avFavPage .page-head__sub").catch(() => "");
const listCards = page => page.$$eval("#avListGrid .av-card-wrap", els => els.map(e => Number(e.dataset.mal)));
const badges = page => page.$$eval("#avListTabs [data-status]", els => Object.fromEntries(els.map(el =>
  [el.dataset.status, Number(el.querySelector(".ed-tabs__count")?.textContent || 0)])));

module.exports = {
  async listsTabs(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: "light",
      locale: "ru-RU" });
    const state = { calls: [] };
    const mocks = accountMocks(state);  // один сервер на все вкладки: state.lists общий
    const tabs = [], writes = [];
    const fanOut = frame => { for (const t of tabs) for (const ws of t.sockets) ws.send(JSON.stringify(frame)); };
    const counts = () => Object.fromEntries(["watching", "planned", "completed", "postponed", "dropped"]
      .map(s => [s, state.lists.filter(l => l.status === s).length]));

    async function open(name, path, ready) {
      const page = await ctx.newPage();
      const tab = { name, page, sockets: [], errors: [], calls: [] };
      tabs.push(tab);
      page.on("pageerror", e => tab.errors.push(String(e.message).slice(0, 200)));
      page.on("request", r => {
        const u = new URL(r.url());
        if (u.pathname.startsWith("/account/")) tab.calls.push(`${r.method()} ${u.pathname}${u.search}`);
      });
      await mocks(page);
      await page.route(/\/src\//, route => route.fulfill({ json: [] }));  // страница тайтла без источников
      await page.route(/\/account\/lists\/\d+\/(status|favorite)$/, route => {
        const req = route.request();
        const [, , , id, kind] = new URL(req.url()).pathname.split("/");
        const body = JSON.parse(req.postData() || "{}");
        writes.push(`${name} ${kind} ${id} ${kind === "status" ? body.status : body.is_favorite}`);
        let l = state.lists.find(x => x.mal_id === Number(id));
        if (!l) {
          l = { mal_id: Number(id), title: body.title || "", poster_url: body.poster_url || "", status: null,
            status_source: "manual", is_favorite: false };
          state.lists.push(l);
        }
        if (kind === "status") Object.assign(l, { status: body.status || null, status_source: "manual" });
        else l.is_favorite = !!body.is_favorite;
        l.updated_at = new Date().toISOString();
        fanOut({ type: "lists", items: [{ ...l }], activity: true });
        return route.fulfill({ json: { ...l } });
      });
      await page.routeWebSocket(/\/ws$/, ws => {
        tab.sockets.push(ws);
        ws.onMessage(m => { if (JSON.parse(String(m)).type === "ping") ws.send(JSON.stringify({ type: "pong" })); });
        ws.onClose(() => { tab.sockets = tab.sockets.filter(x => x !== ws); });
        ws.send(JSON.stringify({ type: "hello", user_id: USER.id, status: STATUS }));
      });
      await page.goto(SITE + path, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(ready, { timeout: 15000 }).catch(() => {});
      return tab;
    }

    const c = await open("C", "/my/favorites", "#avFavPage .av-card");
    const d = await open("D", "/my/lists/watching", "#avListGrid .av-card-wrap");
    const a = await open("A", `/anime/${MAL}`, "#avFavBtn");
    const b = await open("B", `/anime/${MAL}`, "#avFavBtn");
    await settle(b.page, 1500);
    const c0 = { cards: await favCards(c.page), sub: await favSub(c.page) };
    const d0 = { cards: await listCards(d.page), badges: await badges(d.page) };
    const favReads = () => c.calls.filter(x => x === "GET /account/lists?status=favorite").length;

    // A ставит в избранное: в B звезда загорается, в C тайтл первым, число в шапке — по карточкам, без запроса
    await a.page.click("#avFavBtn");
    const fav1 = await until(async () => (await favOn(b.page)) && (await favCards(c.page))[0] === MAL);
    const c1 = { cards: await favCards(c.page), sub: await favSub(c.page) };
    await check(c.page,
      "lists tabs: a favourite added in tab A lights up in tab B and comes first in tab C's «Избранное»",
      fav1 && c1.cards.length === c0.cards.length + 1 && c1.sub === `${c1.cards.length} тайтла` && favReads() === 1
      && JSON.stringify(writes) === JSON.stringify([`A favorite ${MAL} true`]), JSON.stringify({ c0, c1, writes }));
    await shot(c.page, "lists-tabs-favorites-c");

    // A выбирает «Смотрю»: в B меню показывает «Смотрю», в D карточка приходит первой, счётчик — с сервера
    await a.page.click("#avListPickerBtn");
    await a.page.click('#avListPickerPop .lp-option[data-status="watching"]');
    const st1 = await until(async () => (await pickerLabel(b.page)) === "Смотрю" && (await listCards(d.page))[0] === MAL
      && (await badges(d.page)).watching === counts().watching);
    const d1 = { cards: await listCards(d.page), badges: await badges(d.page) };
    await check(d.page,
      "lists tabs: a status set in tab A shows in tab B's menu and first in tab D's «Смотрю», counts follow",
      st1 && d1.cards.length === d0.cards.length + 1 && d1.badges.watching === d0.badges.watching + 1,
      JSON.stringify({ d0, d1, label: await pickerLabel(b.page), writes }));
    await shot(d.page, "lists-tabs-watching-d");

    // D сама переносит «Атаку титанов» в «Просмотрено»: её кадр приходит и к ней, числа вкладок — сервера, не удвоены;
    // в C этот избранный тайтл (запись обновилась последней) поднимается наверх
    const moved = 16498;
    await d.page.click(`.av-card-wrap[data-mal="${moved}"] .card-action-menu`);
    await d.page.click(`.av-card-wrap[data-mal="${moved}"] .lp-option[data-action="move"][data-status="completed"]`);
    await until(async () => !(await listCards(d.page)).includes(moved) && (await favCards(c.page))[0] === moved);
    await settle(d.page, 1000);
    const d2 = { cards: await listCards(d.page), badges: await badges(d.page), server: counts() };
    const same = Object.keys(d2.server).every(s => d2.badges[s] === d2.server[s]);
    await check(d.page,
      "lists tabs: a move made in tab D itself — its tab counts equal the server's after its own frame",
      !d2.cards.includes(moved) && same && d2.server.completed === d0.badges.completed + 1, JSON.stringify({ d0, d2 }));
    await check(c.page, "lists tabs: in tab C the favourite whose entry changed last moves to the top",
      (await favCards(c.page))[0] === moved && favReads() === 1, JSON.stringify({ cards: await favCards(c.page) }));

    // A снимает избранное: в C карточка уходит, число возвращается, в B звезда гаснет
    await a.page.click("#avFavBtn");
    const fav2 = await until(async () => !(await favCards(c.page)).includes(MAL) && (await favOn(b.page)) === false);
    const c2 = { cards: await favCards(c.page), sub: await favSub(c.page) };
    await check(c.page, "lists tabs: the favourite removed in tab A leaves tab C and goes out in tab B",
      fav2 && c2.cards.length === c0.cards.length && c2.sub === c0.sub && (await favOn(a.page)) === false
      && (await pickerLabel(a.page)) === "Смотрю", JSON.stringify({ c0, c2, writes }));

    const errors = tabs.flatMap(t => t.errors.map(m => `${t.name}: ${m}`));
    await check(null, "lists tabs: no page errors in any tab", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
