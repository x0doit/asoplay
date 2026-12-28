/*
 * Сценарий QA «search-ru» — поиск по-русски в каталоге (js/app/catalog.js, ветка russianSearch → /shiki/search →
 * core/functions/catalog_ru.py): фильтры уходят серверу все, карточки — в его порядке, строка под фильтром — «Не учтены: …»,
 * под сеткой — про лучшие совпадения; латиница с годами — верх лет start_to (по дате начала), без текста — end_date MAL; в ветке
 * Jikan «любой из» — не больше трёх запросов («Учтены: … Не учтены: …»), сервер не долистал (truncated) — та же строка; поздний ответ
 * строк в новую страницу не пишет, список жанров — один запрос. Живой прогон
 * случая владельца (снимок 23.11): «Девушки и танки», 2012–2017, по дате выхода, по убыванию и по возрастанию — год в
 * карточке внутри фильтра и по порядку; снимки для владельца.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, check, settle, shot } = require("../lib.cjs");

const OWNER = "Девушки и танки";
const ITEMS = [[33970, "movie", "2017-12-09", "Девушки и танки: Финал"], [14131, "tv", "2012-10-09", "Девушки и танки"],
  [32740, "special", "2016-05-27", "Девушки и танки: Битва за Арису!"]];
const DESKTOP = { viewport: { width: 1360, height: 900 }, locale: "ru-RU", colorScheme: "dark" };
const catalogUrl = (params) => `${SITE}/catalog?${new URLSearchParams(params)}`;
const cards = (page) => page.$$eval("#g .av-card", els => els.map(a => [Number(a.dataset.mal),
  a.querySelector(".av-card-meta")?.textContent || ""]));

async function routed(browser) {
  const ctx = await browser.newContext(DESKTOP);
  const page = await ctx.newPage();
  const asked = [], jikan = [];
  await page.route(/\/shiki\/search\?/, route => {
    asked.push(Object.fromEntries(new URL(route.request().url()).searchParams));
    return route.fulfill({ json: { data: ITEMS.map(([id, kind, aired_on, russian]) => ({ id, kind, aired_on, russian, name: russian })),
      pagination: { current_page: 1, has_next_page: false, last_visible_page: 1 }, ignored_genres: [62], truncated: true } });
  });
  await page.route(/\/proxy\/jikan\/anime\?/, route => {
    jikan.push(Object.fromEntries(new URL(route.request().url()).searchParams));
    return route.fulfill({ json: { data: [], pagination: { current_page: 1, has_next_page: false, last_visible_page: 1 } } });
  });
  const filters = { type: "tv", status: "complete", from_year: "2012", to_year: "2017", genres: "1,62", genres_all: "1",
    order_by: "start_date", sort: "asc" };
  await page.goto(catalogUrl({ q: OWNER, ...filters }), { waitUntil: "domcontentloaded" }); await settle(page, 1500);
  const sent = asked[0] || {};
  await check(page, "search-ru: every filter goes to the server", Object.entries(filters).every(([k, v]) => sent[k] === v)
    && sent.q === OWNER, JSON.stringify(sent));
  const shown = await cards(page);
  await check(page, "search-ru: the cards keep the server's order", shown.map(c => c[0]).join(",") === "33970,14131,32740",
    shown.map(c => c[0]).join(","));
  const line = (sel) => page.$eval(sel, el => el.hidden ? "" : el.textContent);
  const [note, more] = [await line("#catalogNote"), await line("#catalogMore")];
  await check(page, "search-ru: one short line under the filter", note === "Не учтены: Исэкай", note);
  await check(page, "search-ru: one short line under the grid", more === "Показаны лучшие совпадения — уточните запрос", more);
  // Снимков с подменённым ответом нет: владельцу — только живые (ниже)

  await page.goto(catalogUrl({ q: "girls und panzer", from_year: "2012", to_year: "2017", order_by: "start_date" }),
    { waitUntil: "domcontentloaded" }); await settle(page, 1000);
  await page.goto(catalogUrl({ from_year: "2012", to_year: "2017", order_by: "start_date" }), { waitUntil: "domcontentloaded" });
  await settle(page, 1000);
  const latin = jikan.find(p => p.q), bare = jikan.find(p => !p.q);
  await check(page, "search-ru: Latin text bounds the years by the start date, no text keeps MAL's end_date",
    latin?.start_to === "2017-12-31" && !latin?.end_date && bare?.end_date === "2017-12-31" && !bare?.start_to,
    JSON.stringify([latin, bare]));
  await ctx.close();
}

async function routedJikan(browser) {
  const ctx = await browser.newContext(DESKTOP);
  const page = await ctx.newPage();
  const asked = [];
  await page.route(/\/shiki\/batch\?/, route => route.fulfill({ json: {} }));  // русские названия карточкам не нужны
  await page.route(/\/proxy\/jikan\/anime\?/, route => {
    const params = Object.fromEntries(new URL(route.request().url()).searchParams);
    asked.push(params);  // верх лет режет наш каталог: сервер не долистал — truncated; «nothing» — и не нашёл ничего
    const type = params.q === "pv" ? "PV" : "TV";  // «pv» — только ролики: сетка их отбросит, карточек не будет
    const found = params.start_to && params.q !== "nothing" ? [{ mal_id: 5081, title: "Love", type, images: {} }] : [];
    return route.fulfill({ json: { data: found, pagination: { current_page: 1, has_next_page: false, last_visible_page: 1 },
      ...(params.start_to ? { truncated: true } : {}) } });
  });
  const line = (sel) => page.$eval(sel, el => el.hidden ? "" : el.textContent);
  const more = "Показаны лучшие совпадения — уточните запрос";
  await page.goto(catalogUrl({ q: "love", to_year: "1995", order_by: "start_date", genres: "1,2,4,7,8" }),
    { waitUntil: "domcontentloaded" }); await settle(page, 1500);
  const genres = asked.map(p => p.genres).sort().join(",");
  await check(page, "search-ru jikan: any of the genres is at most three requests", genres === "1,2,4", genres);
  const note = await line("#catalogNote");
  await check(page, "search-ru jikan: the line names the genres it took and the rest",
    note === "Учтены: Экшен, Приключения, Комедия. Не учтены: Детектив, Драма", note);
  const many = await line("#catalogMore");
  await page.goto(catalogUrl({ q: "love", to_year: "1995" }), { waitUntil: "domcontentloaded" }); await settle(page, 1000);
  const single = await line("#catalogMore");
  await page.goto(catalogUrl({ q: "love" }), { waitUntil: "domcontentloaded" }); await settle(page, 1000);
  const plain = await line("#catalogMore");
  await page.goto(catalogUrl({ q: "nothing", to_year: "1995" }), { waitUntil: "domcontentloaded" }); await settle(page, 1000);
  const empty = await line("#catalogMore");  // пустая сетка сама говорит «ничего не найдено»
  await page.goto(catalogUrl({ q: "pv", to_year: "1995" }), { waitUntil: "domcontentloaded" }); await settle(page, 1000);
  const dropped = await line("#catalogMore");  // данные есть, а карточек нет — так же
  await check(page, "search-ru jikan: a response the server did not finish says so under the grid, an empty one does not",
    many === more && single === more && plain === "" && empty === "" && dropped === "",
    JSON.stringify([many, single, plain, empty, dropped]));
  await ctx.close();
}

async function live(browser) {
  const ctx = await browser.newContext({ ...DESKTOP, viewport: { width: 1360, height: 1500 } });  // фильтр и подписи карточек на одном снимке
  const page = await ctx.newPage();
  for (const [sort, tag] of [["", "desc"], ["asc", "asc"]]) {
    await page.goto(catalogUrl({ q: OWNER, from_year: "2012", to_year: "2017", order_by: "start_date", ...(sort ? { sort } : {}) }),
      { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#g .av-card", { timeout: 30000 }); await settle(page, 1500);
    const years = (await cards(page)).map(([, meta]) => Number((meta.match(/(\d{4})\s*$/) || [])[1]));
    const ordered = years.every((y, i) => !i || (tag === "desc" ? y <= years[i - 1] : y >= years[i - 1]));
    await check(page, `search-ru owner's case ${tag}: by start year, all inside 2012–2017`,
      years.length > 0 && ordered && years.every(y => y >= 2012 && y <= 2017), years.join(","));
    await shot(page, `search-ru-owner-${tag}`);
  }
  // Обе строки — на настоящих запросах: жанр без пары у Shikimori (Исэкай) к случаю владельца; широкий запрос по дате
  await page.goto(catalogUrl({ q: OWNER, from_year: "2012", to_year: "2017", order_by: "start_date", genres: "62" }),
    { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#g .av-card", { timeout: 30000 }); await settle(page, 1500);
  const note = await page.$eval("#catalogNote", el => el.hidden ? "" : el.textContent);
  await check(page, "search-ru live: unpaired genres are named under the filter", note === "Не учтены: Исэкай", note);
  await page.$eval("#catalogNote", el => el.scrollIntoView({ block: "start" })); await page.waitForTimeout(300);
  await shot(page, "search-ru-live-note");
  // «Любой из», четыре жанра, один без пары у Shikimori: в запросе три с парой, строка называет и взятые, и нет
  const answer = page.waitForResponse(r => r.url().includes("/shiki/search?"), { timeout: 30000 });
  await page.goto(catalogUrl({ q: OWNER, genres: "1,62,4,2", order_by: "start_date" }), { waitUntil: "domcontentloaded" });
  const body = await (await answer).json(); await settle(page, 1500);
  const took = await page.$eval("#catalogNote", el => el.hidden ? "" : el.textContent);
  await check(page, "search-ru live: any of four genres, one unpaired — three asked, the line names both",
    JSON.stringify([body.used_genres, body.ignored_genres]) === "[[1,4,2],[62]]"
    && took === "Учтены: Экшен, Комедия, Приключения. Не учтены: Исэкай", JSON.stringify([body.used_genres, body.ignored_genres, took]));
  await page.$eval("#catalogNote", el => el.scrollIntoView({ block: "start" })); await page.waitForTimeout(300);
  await shot(page, "search-ru-live-took");
  await page.goto(catalogUrl({ q: "любовь", order_by: "start_date" }), { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#g .av-card", { timeout: 30000 }); await settle(page, 1500);
  const more = await page.$eval("#catalogMore", el => el.hidden ? "" : el.textContent);
  await check(page, "search-ru live: a long result says so under the grid", more === "Показаны лучшие совпадения — уточните запрос", more);
  await page.$eval("#catalogMore", el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(300);
  await shot(page, "search-ru-live-more");
  await ctx.close();
}

async function routedRace(browser) {
  const ctx = await browser.newContext(DESKTOP);
  const page = await ctx.newPage();
  const empty = { data: [], pagination: { current_page: 1, has_next_page: false, last_visible_page: 1 } };
  let genresAsked = 0, searches = 0, release;
  const late = new Promise(resolve => { release = resolve; });
  await page.route(/\/proxy\/jikan\/genres\/anime/, async route => {
    genresAsked += 1;
    await new Promise(resolve => setTimeout(resolve, 1500));  // список ещё в пути, когда о нём спрашивают второй раз
    return route.fulfill({ json: { data: [{ mal_id: 62, name: "Isekai" }, { mal_id: 1, name: "Action" }] } });
  });
  await page.route(/\/shiki\/search\?/, async route => {
    if (++searches === 2) await late;  // второй поиск ответит, когда человек уже ушёл с его страницы
    const data = ITEMS.map(([id, kind, aired_on, russian]) => ({ id, kind, aired_on, russian, name: russian }));
    return route.fulfill({ json: { ...empty, data, ignored_genres: [62], truncated: true } });
  });
  await page.route(/\/proxy\/jikan\/anime\?/, route => route.fulfill({ json: empty }));
  const line = (sel) => page.$eval(sel, el => el.hidden ? "" : el.textContent);
  const go = (href) => page.evaluate(h => { const a = Object.assign(document.createElement("a"), { href: h });
    document.body.append(a); a.click(); a.remove(); }, href);  // переход внутри приложения, как по ссылке
  await page.goto(catalogUrl({ q: OWNER, genres: "62" }), { waitUntil: "domcontentloaded" });
  const early = await page.waitForSelector("#g .av-card", { timeout: 1200 }).then(() => true, () => false);
  const before = await line("#catalogNote");  // сетка уже есть, имена жанров ещё в пути
  await check(page, "search-ru: the grid does not wait for the genre names", early && before === "",
    JSON.stringify([early, before]));
  await settle(page, 1500);
  const first = await line("#catalogNote");
  await check(page, "search-ru: the genre list is one request for the filter and the line",
    genresAsked === 1 && first === "Не учтены: Исэкай", JSON.stringify([genresAsked, first]));
  await go(`/catalog?${new URLSearchParams({ q: "Наруто", genres: "62" })}`); await page.waitForTimeout(500);  // не settle: поиск ждёт
  await go("/catalog?q=love"); await page.waitForTimeout(800);  // ушёл, пока второй поиск в пути
  release(); await settle(page, 1000);
  const stale = [await line("#catalogNote"), await line("#catalogMore")];
  await check(page, "search-ru: a late answer writes no lines into the next page", stale.join("") === "" && searches === 2,
    JSON.stringify([searches, ...stale]));
  await ctx.close();
}

module.exports = {
  async searchRu(browser) { await routed(browser); await routedJikan(browser); await routedRace(browser); await live(browser); },
};
