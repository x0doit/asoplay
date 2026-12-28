/*
 * Сценарий QA «grids-live» — пометки тайтлов из панели в открытых сетках без перезагрузки (И7). Подменены /health и
 * живое соединение (состояние сайта — как его пришлёт сервер), каталог /proxy/jikan (как сервер: скрытые убраны до
 * среза, страница добрана из запаса), AniList, Shikimori и картинки. Открыты главная и каталог: кадр status со скрытыми
 * тайтлами — карточка уходит сразу, до перечитывания, каталог перечитан мимо кеша и снова полон, а «Топ» главной добрал
 * карточку из загруженного без запроса; скрытие снято — карточки на прежних местах, открытые сетки перечитаны;
 * закреплённый тайтл — первый слайд карусели «Рекомендуем»; он же 18+ — его слайда нет, запросов больше нет.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, STATUS, check, shot, settle } = require("../lib.cjs");

const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);
const POOLS = { top: range(1000, 30), season: range(2000, 30), trending: range(3000, 30), catalog: range(4000, 60) };
const TRENDING = range(6001, 8);             // тренд AniList в карусели
const PIN = 5001;                            // закрепят в панели: в тренде его нет
const [HOME_HIDE, CAT_HIDE] = [1003, 4003];  // четвёртые карточки «Топа» главной и каталога
// Название из букв: число на конце normTitle срезает, и сетка сочла бы тайтлы повторами
const name = id => `QA ${[...String(id)].map(d => "abcdefghij"[d]).join("")}`;
const anime = id => ({ mal_id: id, title: name(id), type: "TV", episodes: 12, year: 2026,
  images: { jpg: { large_image_url: `https://img.test/${id}.png` } } });
const media = id => ({ idMal: id, title: { english: name(id), romaji: name(id) },
  bannerImage: `https://img.test/b${id}.png`, coverImage: { large: `https://img.test/c${id}.png`,
    extraLarge: `https://img.test/c${id}.png` }, averageScore: 80, episodes: 12, format: "TV", seasonYear: 2026,
  genres: ["Action"], description: "QA" });
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const json = (route, body) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
// Признак, а не пауза: спрашивает каждые 100 мс, пока не станет правдой, но не дольше 8 с
async function until(probe) {
  for (const end = Date.now() + 8000; Date.now() < end; await new Promise(r => setTimeout(r, 100))) {
    if (await probe()) return true;
  }
  return false;
}

module.exports = {
  async gridsLive(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: "light",
      locale: "ru-RU" });
    const site = { notice: null, hidden: [], adult: [], pinned: [], login: { social: true, password: true },
      sources: [], players: {} };
    const status = () => ({ ok: true, sources: STATUS.sources, cooling: [], vpn: STATUS.vpn, site });
    const errors = [], pinnedAsks = [], sockets = [];
    await ctx.route(/\/health(\?|$)/, route => json(route, status()));
    await ctx.route(/^https:\/\/img\.test\//,
      route => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    await ctx.route(/\/shiki\//, route => json(route, {}));
    await ctx.route(/\/proxy\/anilist/, route => {
      const { variables } = JSON.parse(route.request().postData() || "{}");
      if (variables?.ids) pinnedAsks.push(variables.ids);
      const list = variables?.ids ? variables.ids.filter(id => id === PIN) : TRENDING.slice(0, variables?.n || 8);
      return json(route, { data: { Page: { media: list.map(media) } } });
    });
    await ctx.route(/\/proxy\/jikan\//, route => {
      const u = new URL(route.request().url());
      const path = u.pathname.slice(u.pathname.indexOf("/proxy/jikan") + "/proxy/jikan".length);
      const pool = path.startsWith("/top/") ? POOLS.top : path.startsWith("/seasons/") ? POOLS.season
        : path !== "/anime" ? null : u.searchParams.get("status") === "airing" ? POOLS.trending : POOLS.catalog;
      if (!pool) return json(route, { data: [] });
      const limit = Number(u.searchParams.get("limit") || 24), page = Number(u.searchParams.get("page") || 1);
      const rows = pool.filter(id => !site.hidden.includes(id)), at = (page - 1) * limit;
      return json(route, { data: rows.slice(at, at + limit).map(anime),
        pagination: { last_visible_page: Math.ceil(rows.length / limit), has_next_page: rows.length > at + limit } });
    });
    // Запросы страницы (fresh — мимо кеша браузера) и когда карточка ушла: перестановка на месте тоже снимает узел, но
    // он тут же снова в сетке
    await ctx.addInitScript(() => {
      const qa = window.__qa = { fetches: [], gone: {} };
      const fetch0 = window.fetch;
      window.fetch = function (input, init) {
        qa.fetches.push({ url: String(input?.url || input), fresh: init?.cache === "no-cache", t: performance.now() });
        return fetch0.apply(this, arguments);
      };
      new MutationObserver(list => {
        for (const m of list) {
          for (const n of m.removedNodes) {
            if (n.dataset?.mal && !n.isConnected) qa.gone[n.dataset.mal] ??= performance.now();
          }
        }
      }).observe(document, { childList: true, subtree: true });
    });
    const open = async path => {
      const page = await ctx.newPage();
      page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
      await page.routeWebSocket(/\/ws$/, ws => {
        sockets.push(ws);
        ws.onMessage(m => { if (JSON.parse(String(m)).type === "ping") ws.send(JSON.stringify({ type: "pong" })); });
        ws.onClose(() => sockets.splice(sockets.indexOf(ws), 1));
        ws.send(JSON.stringify({ type: "hello", user_id: null, status: status() }));
      });
      await page.goto(SITE + path, { waitUntil: "domcontentloaded" });
      return page;
    };
    const push = change => {
      Object.assign(site, change);
      for (const ws of sockets) ws.send(JSON.stringify({ type: "status", status: status() }));
      return Date.now();
    };
    const cards = (page, grid) => page.$$eval(`${grid} .av-card`, els => els.map(el => Number(el.dataset.mal)));
    const qa = page => page.evaluate(() => window.__qa);
    const fresh = async page => (await qa(page)).fetches.filter(f => f.fresh && f.url.includes("/proxy/jikan/"));
    const badges = () => home.$$eval("#avHero .hero-slide .hero-badge", els => els.map(el => el.textContent.trim()));
    const titles = () => home.$$eval("#avHero .hero-title", els => els.map(el => el.textContent.trim()));

    const home = await open("/");
    const cat = await open("/catalog");
    await until(async () => (await cards(home, "#topGrid")).length === 12 && (await titles()).length === 8
      && (await cards(cat, "#g")).length === 24 && sockets.length === 2);
    await settle(cat, 800);

    // Скрыли по тайтлу в «Топе» главной и в каталоге: карточки уходят сразу; каталог (23 из 24) перечитан мимо кеша
    // и добран сервером, «Топ» (12 из 18 загруженных) добрал сам и не перечитан — нет и после паузы перечитывания
    const hidAt = push({ hidden: [HOME_HIDE, CAT_HIDE] });
    const refilled = await until(async () => {
      const c = await cards(cat, "#g");
      return c.length === 24 && !c.includes(CAT_HIDE) && c.includes(4024);
    });
    await home.waitForTimeout(Math.max(0, hidAt + 3500 - Date.now()));  // само отсутствие: пауза — до 3 с
    const [hq, cq, catFresh, top] = [await qa(home), await qa(cat), await fresh(cat), await cards(home, "#topGrid")];
    await check(cat,
      "grids live: a hidden title leaves at once, the catalog reads its page again past the cache, the home grid refills",
      refilled && catFresh.length === 1 && cq.gone[CAT_HIDE] < catFresh[0].t && hq.gone[HOME_HIDE] > 0
      && top.length === 12 && !top.includes(HOME_HIDE) && top.includes(1012) && !hq.fetches.some(f => f.fresh),
      JSON.stringify({ catFresh: catFresh.length, gone: cq.gone[CAT_HIDE], read: catFresh[0]?.t, top,
        homeFresh: hq.fetches.filter(f => f.fresh).length }));
    await shot(cat, "grids-live-catalog-hidden");

    // Сняли скрытие: карточки на прежних местах, перечитаны все открытые сетки каталога — три на главной и каталог
    push({ hidden: [] });
    const back = await until(async () => (await cards(cat, "#g"))[3] === CAT_HIDE
      && (await cards(home, "#topGrid"))[3] === HOME_HIDE && (await fresh(home)).length === 3
      && (await fresh(cat)).length === 2);
    await settle(home, 500);
    await check(home, "grids live: shown again, the titles come back to their places and the open grids read again",
      back && (await cards(cat, "#g")).length === 24 && (await fresh(home)).length === 3
      && (await fresh(cat)).length === 2,
      JSON.stringify({ cat: (await cards(cat, "#g")).slice(0, 5), top: (await cards(home, "#topGrid")).slice(0, 5),
        homeFresh: (await fresh(home)).length, catFresh: (await fresh(cat)).length }));

    // Закрепили: все закреплённые одним запросом после паузы, первый слайд — «Рекомендуем»
    push({ pinned: [PIN] });
    const pinned = await until(async () => (await badges())[0] === "Рекомендуем");
    await check(home, "grids live: a pinned title opens the carousel as «Рекомендуем»",
      pinned && (await titles())[0] === name(PIN) && JSON.stringify(pinnedAsks) === JSON.stringify([[PIN]]),
      JSON.stringify({ badges: await badges(), asks: pinnedAsks }));
    await shot(home, "grids-live-home-pinned");

    // 18+: слайд закреплённого уходит без запросов
    push({ adult: [PIN] });
    const adult = await until(async () => !(await titles()).includes(name(PIN)));
    await check(home, "grids live: the same title marked 18+ leaves the carousel",
      adult && (await titles()).length === 8 && !(await badges()).includes("Рекомендуем") && pinnedAsks.length === 1,
      JSON.stringify({ titles: await titles(), asks: pinnedAsks.length }));

    await check(null, "grids live: no page errors", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
