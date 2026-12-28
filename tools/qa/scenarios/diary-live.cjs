/*
 * Сценарий QA «diary-live» — свой дневник активности сразу во всех вкладках. Свой профиль открыт, сервер подменён:
 * дневник — массив записей, GET /profile/{h}/activity отдаёт по нему граф и 10 последних действий, /activity/recent —
 * ленту с фильтром. Кадр «personal» с activity и кадр «lists» с activity или без поля (досмотр по каталогу) — один GET
 * периода на экране: новая запись встаёт первой в ленте, клетка дня считает её; кадры одной записи подряд — тоже один;
 * activity false — ни одного. В «Дневнике активности» с фильтром «Оценки» перечитываются период 30 дней и лента с тем
 * же фильтром. После обрыва связи — один GET. Раскрытая лента (60 записей) при графе 365 дней, сдвинутом от правого
 * края: после кадра те же 60 — частями 50 и 10 (больше limit сервер не берёт), новая сверху, граф на месте. Чужой
 * профиль своим кадрам не следует.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, STATUS, accountMocks, check, shot, settle } = require("../lib.cjs");

const GROUPS = { watch: ["watch_start", "watch_continue", "complete"], lists: ["list_add", "list_move", "list_remove"],
  favorites: ["favorite", "unfavorite"], rate: ["rate", "unrate"] };  // как KIND_GROUPS сервера
const FRIEND = { id: 900002, handle: "qa-friend", profile_path: "/@qa-friend", name: "Друг", avatar: "",
  avatar_small: "" };
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
// Признак, а не пауза: спрашивает каждые 100 мс, пока не станет правдой, но не дольше ms
async function until(probe, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 100))) {
    if (await probe()) return true;
  }
  return false;
}
const firstEntry = page => page.textContent("#avActRecent .act-entry")
  .then(t => (t || "").replace(/\s+/g, " "), () => "");
const todayCount = page => page.$eval(`#avProfileActivity .gh-cell[data-date="${day(Date.now())}"]`,
  el => Number(el.dataset.count)).catch(() => null);
const rows = page => page.$$eval("#avActRecent .act-events > li", els => els.length).catch(() => 0);  // записи ленты

module.exports = {
  async diaryLive(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: "light",
      locale: "ru-RU" });
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
    await accountMocks({ calls: [] })(page);
    const at = (ms = Date.now()) => new Date(ms).toISOString();
    const entry = (kind, mal_id, title, extra = {}) => ({ kind, mal_id, title, poster_url: "", meta: "", at: at(),
      episode_num: null, ...extra });
    const diary = [entry("list_add", 30276, "Ванпанчмен", { at: at(Date.now() - 864e5) }),
      entry("favorite", 38000, "Клинок, рассекающий демонов", { at: at(Date.now() - 864e5 - 6e5) }),
      ...Array.from({ length: 60 }, (_, i) => entry("list_add", 100 + i, `Тайтл ${i}`,
        { at: at(Date.now() - 2 * 864e5 - i * 6e4) }))];
    const graph = (n) => {
      const cells = Array.from({ length: n }, (_, k) => {
        const d = day(Date.now() - (n - 1 - k) * 864e5);
        return { d, n: diary.filter(x => x.at.slice(0, 10) === d).length };
      });
      const events = cells.reduce((s, c) => s + c.n, 0);
      return { period_days: n, from: cells[0].d, to: cells[n - 1].d, days: cells, recent: diary.slice(0, 10),
        totals: { events, active_days: cells.filter(c => c.n).length, max_on_day: Math.max(...cells.map(c => c.n)),
          streak_current: 1, streak_best: 1, by_kind: {} } };
    };
    const reads = [], friendReads = [];
    await page.route(/\/profile\/qa-viewer\/activity/, route => {
      const url = new URL(route.request().url());
      reads.push(url.pathname.replace("/profile/qa-viewer", "") + url.search);
      const n = Number(url.searchParams.get("days"));
      if (!url.pathname.endsWith("/recent")) return route.fulfill({ json: graph(n) });
      const kinds = GROUPS[url.searchParams.get("group")], all = diary.filter(x => !kinds || kinds.includes(x.kind));
      const from = Number(url.searchParams.get("offset")), to = from + Number(url.searchParams.get("limit"));
      return route.fulfill({ json: { items: all.slice(from, to), has_more: all.length > to } });
    });
    await page.route(/\/profile\/qa-friend\//, route => {
      const url = new URL(route.request().url());
      friendReads.push(url.pathname + url.search);
      if (url.pathname.endsWith("/summary")) {
        return route.fulfill({ json: { user: FRIEND, is_owner: false, counts: null,
          activity: { ...graph(365), recent: [] }, privacy: { hide_lists: true, hide_activity: false } } });
      }
      return route.fulfill({ json: url.pathname.endsWith("/recent") ? { items: [], has_more: false } : graph(30) });
    });
    let sockets = [];
    await page.routeWebSocket(/\/ws$/, ws => {
      sockets.push(ws);
      ws.onMessage(m => { if (JSON.parse(String(m)).type === "ping") ws.send(JSON.stringify({ type: "pong" })); });
      ws.onClose(() => { sockets = sockets.filter(x => x !== ws); });
      ws.send(JSON.stringify({ type: "hello", user_id: USER.id, status: STATUS }));
    });
    const send = (...frames) => { for (const ws of sockets) for (const f of frames) ws.send(JSON.stringify(f)); };
    const listsItem = (mal_id, status) => ({ mal_id, title: "", poster_url: "", status, status_source: "auto",
      is_favorite: false, updated_at: at() });

    await page.goto(SITE + "/@qa-viewer", { waitUntil: "domcontentloaded" });
    await until(() => reads.length > 0 && page.isVisible("#avActRecent .act-entry"), 15000);
    await settle(page, 1000);
    const start = [...reads];

    // Оценка в другой вкладке: дневник получил запись, кадр «personal» с activity
    let k = reads.length;
    diary.unshift(entry("rate", 52991, "Фрирен", { meta: "8" }));
    send({ type: "personal", what: "rating", mal_id: 52991, score: 8, activity: true });
    const rated = await until(async () => /Фрирен.*Оценил аниме/.test(await firstEntry(page)));
    await settle(page, 300);
    await check(page,
      "diary live: a rating frame with activity re-reads the period on screen once, the entry comes first",
      rated && JSON.stringify(reads.slice(k)) === JSON.stringify(["/activity?days=365"])
      && (await todayCount(page)) === 1,
      JSON.stringify({ start, after: reads.slice(k), today: await todayCount(page), first: await firstEntry(page) }));
    await shot(page, "diary-live-rated");

    // Прогресс: «personal» watch с activity и «lists» правила прогресса без поля — подряд, один GET
    k = reads.length;
    diary.unshift(entry("watch_start", 52991, "Фрирен", { episode_num: 1 }));
    send({ type: "personal", what: "watch", mal_id: 52991, history: null, activity: true },
      { type: "lists", items: [listsItem(52991, "watching")] });
    const started = await until(async () => /Начал просмотр/.test(await firstEntry(page)));
    await settle(page, 300);
    await check(page, "diary live: frames of one write in a row (personal watch, lists of the progress rule) — one GET",
      started && JSON.stringify(reads.slice(k)) === JSON.stringify(["/activity?days=365"]),
      JSON.stringify(reads.slice(k)));

    // Озвучка и ручная смена без новой записи дневника: activity false — запросов нет (отсутствие: ждём 600 мс)
    k = reads.length;
    send({ type: "personal", what: "dub", mal_id: 52991, dub_norm: "anidub", activity: false },
      { type: "lists", items: [{ ...listsItem(52991, "planned"), status_source: "manual" }], activity: false });
    await settle(page, 600);
    await check(page, "diary live: frames with activity false re-read nothing", reads.length === k,
      JSON.stringify(reads.slice(k)));

    // Досмотр по каталогу: «Завершил» в дневнике, кадр «lists» без поля activity — один GET
    k = reads.length;
    diary.unshift(entry("complete", 16498, "Атака титанов", { meta: "auto" }));
    send({ type: "lists", items: [listsItem(16498, "completed")] });
    const done = await until(async () => /Атака титанов.*Завершил/.test(await firstEntry(page)));
    await settle(page, 300);
    await check(page, "diary live: a lists frame without activity (catalogue completion) — one GET, «Завершил» first",
      done && JSON.stringify(reads.slice(k)) === JSON.stringify(["/activity?days=365"]),
      JSON.stringify(reads.slice(k)));

    // «Дневник активности» с фильтром «Оценки»: период 30 дней и лента своим запросом, фильтр остаётся
    await page.click('[data-profile-mode="diary"]');
    await until(() => reads.includes("/activity?days=30"));
    await page.click('.act-filter-btn[data-group="rate"]');
    await until(() => reads.some(r => r.includes("group=rate")));
    await settle(page, 300);
    k = reads.length;
    diary.unshift(entry("rate", 1535, "Тетрадь смерти", { meta: "9" }));
    send({ type: "personal", what: "rating", mal_id: 1535, score: 9, activity: true });
    const filtered = await until(async () => /Тетрадь смерти/.test(await firstEntry(page)));
    await settle(page, 300);
    const kinds = await page.$$eval("#avActRecent .act-events span", els => els.map(e => e.textContent.trim()));
    const want = ["/activity?days=30", "/activity/recent?offset=0&limit=10&group=rate"];
    await check(page,
      "diary live: diary mode with «Оценки» — the 30-day period and the feed with its filter, one GET each",
      filtered && JSON.stringify(reads.slice(k)) === JSON.stringify(want)
      && await page.isVisible('.act-filter-btn.is-active[data-group="rate"]')
      && kinds.every(t => /оценк|Оценил/.test(t)),
      JSON.stringify({ reads: reads.slice(k), kinds }));
    await shot(page, "diary-live-diary-rate");

    // Обрыв связи: запись пришла, пока кадров не было; после переподключения — один GET
    await page.click('.act-filter-btn[data-group="all"]');
    await until(() => reads.some(r => r.includes("group=all")));
    await settle(page, 300);
    k = reads.length;
    for (const ws of [...sockets]) ws.close();
    diary.unshift(entry("favorite", 5114, "Стальной алхимик: Братство"));
    const back = await until(async () => /Стальной алхимик.*Добавил в избранное/.test(await firstEntry(page)), 20000);
    await settle(page, 300);
    await check(page, "diary live: after a dropped link the own profile re-reads once",
      back && JSON.stringify(reads.slice(k)) === JSON.stringify(["/activity?days=30"]) && sockets.length === 1,
      JSON.stringify({ reads: reads.slice(k), sockets: sockets.length }));

    // Раскрытая лента: 60 записей («Показать ещё 10» пять раз), граф 365 дней в узком окне сдвинут от правого края
    await page.setViewportSize({ width: 480, height: 860 });
    await page.click('.act-period[data-days="365"]');
    await until(() => page.isVisible("#avProfileActivity .gh-scroll"));
    for (let n = 20; n <= 60; n += 10) {
      await page.click("#avActMore");
      await until(async () => (await rows(page)) === n);
    }
    const moved = await page.$eval("#avProfileActivity .gh-scroll",
      el => { el.scrollLeft = 100; return el.scrollWidth - el.clientWidth > 200 ? el.scrollLeft : -1; });
    k = reads.length;
    diary.unshift(entry("rate", 9253, "Врата Штейна", { meta: "10" }));
    send({ type: "personal", what: "rating", mal_id: 9253, score: 10, activity: true });
    const kept = await until(async () => /Врата Штейна/.test(await firstEntry(page)) && (await rows(page)) === 60);
    await settle(page, 300);
    const left = await page.$eval("#avProfileActivity .gh-scroll", el => el.scrollLeft);
    const parts = ["offset=0&limit=50", "offset=50&limit=10"].map(p => `/activity/recent?${p}&group=all`);
    await check(page,
      "diary live: an expanded feed keeps its 60 entries (parts of 50 and 10), the new one first; a moved graph stays",
      kept && moved === 100 && left === moved
      && JSON.stringify(reads.slice(k)) === JSON.stringify(["/activity?days=365", ...parts]),
      JSON.stringify({ reads: reads.slice(k), rows: await rows(page), moved, left }));
    await shot(page, "diary-live-expanded");
    await page.setViewportSize({ width: 1280, height: 860 });

    // Чужой профиль: свои кадры с activity его не перечитывают
    await page.goto(SITE + "/@qa-friend", { waitUntil: "domcontentloaded" });
    const shown = await until(async () => sockets.length === 1 && await page.isVisible("#avProfileActivity .act-head"),
      15000);
    await settle(page, 1000);
    const f = friendReads.length;
    k = reads.length;
    send({ type: "personal", what: "rating", mal_id: 52991, score: 7, activity: true },
      { type: "lists", items: [listsItem(52991, "watching")] });
    await settle(page, 600);
    await check(page, "diary live: another person's profile does not follow own frames",
      shown && f >= 2 && friendReads.length === f && reads.length === k,
      JSON.stringify({ shown, opened: friendReads.slice(0, f), friend: friendReads.slice(f), own: reads.slice(k) }));

    await check(page, "diary live: no page errors", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
