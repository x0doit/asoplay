/*
 * Сценарий QA «progress-live» — свой прогресс сразу во всех вкладках (кадр «personal», часть watch). Четыре вкладки
 * одного человека на подменах аккаунта, источников «Фрирен» (28 серий) и /ws, чат серии — на подмене (chat-mock.cjs).
 * Сервер подменён: событие прогресса, которым серия впервые досмотрена, пишет серию и строку «Продолжить просмотр» и
 * шлёт кадр с этой строкой во все живые вкладки, как core/api/sections/lists/progress_event.py; другие события —
 * без кадра. Вкладки:
 * - B досматривает 1-ю серию на подставном кадре Kodik (как watching-pause.cjs) и встаёт на паузу. Первые 5 с серии
 *   плеер сигналы времени не считает (js/player/autonext.js), поэтому время и длительность идут раз в секунду, пока
 *   сервер не получит событие;
 * - A — страница тайтла без плеера (озвучек нет): перечитывает серии один раз, 1-я отмечена просмотренной;
 * - C — «Продолжить просмотр»: тайтл сверху сразу, без запроса, плитка — на следующую серию;
 * - D играет тот же тайтл (время идёт раз в секунду): ни кадр, ни перечитывание её не трогают — серия и точка свои,
 *   «Продолжить с» нет; B, которая досмотрела и ещё играет, тоже ничего не перечитывает.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, STATUS, accountMocks, check, shot, settle } = require("../lib.cjs");
const { chatDb, chatRoute, CHAT_ROUTE } = require("../chat-mock.cjs");

const MAL = 52991;
// Kodik с путём серии страница открывает по этому пути со своего хоста (js/player/frame.js), его документ — подставной:
// сигналы — по команде сценария; run(t, d) — раз в секунду длительность d и время видео с t, halt() — стоп
const KODIK = "https://kodikplayer.com/seria/1/qa-progress/720p";
const FAKE = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><script>
window.say = (key, value) => parent.postMessage({ key, value }, "*");
window.run = (t, d) => { window.timer = setInterval(() => {
  say("kodik_player_duration_update", d); say("kodik_player_time_update", t++); }, 1000); };
window.halt = () => clearInterval(window.timer);
</script>`;
const EPISODES = Array.from({ length: 28 }, (_, i) => ({ num: i + 1, title: `Эпизод ${i + 1}`, key: `qa-ep-${i + 1}` }));
const VOICE = [{ name: "Озвучка QA", norm: "qa", kind: "voice", key: "qa-dub" }];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Признак, а не пауза: спрашивает каждые 100 мс, пока не станет правдой, но не дольше 10 с
async function until(probe) {
  for (const end = Date.now() + 10000; Date.now() < end; await sleep(100)) if (await probe()) return true;
  return false;
}
// Запись «Продолжить просмотр» тайтла в store вкладки — из того же модуля аккаунта, что у страницы
const watchOf = page => page.evaluate(async (id) => {
  const url = performance.getEntriesByType("resource").map(e => e.name).find(n => n.includes("/js/account.js"));
  return (await import(url)).store.getWatch(id);
}, MAL);

module.exports = {
  async progressLive(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: "light", locale: "ru-RU" });
    const server = { calls: [], progress: {}, events: [] };
    const tabs = [];
    const fanOut = frame => { for (const t of tabs) for (const ws of t.sockets) ws.send(JSON.stringify(frame)); };

    // Событие прогресса: первый досмотр серии — строка ленты и кадр всем вкладкам; позиция — только в прогресс серии
    function progressEvent(tab, e) {
      server.events.push(`${tab} ${e.episode_num}:${e.seconds}`);
      const rows = server.progress[MAL] ??= [];
      let row = rows.find(r => r.episode_num === e.episode_num);
      const was = !!row && row.duration > 0 && row.seconds >= row.duration * 0.92;
      if (!row) rows.push(row = { episode_num: e.episode_num, seconds: 0, duration: 0 });
      Object.assign(row, { seconds: Math.max(row.seconds, e.seconds), duration: e.duration, last_seconds: e.seconds });
      if (was || !(e.duration > 0 && e.seconds >= e.duration * 0.92)) return;
      const history = { mal_id: MAL, last_episode: e.episode_num, episode_seconds: e.seconds, episode_duration: e.duration,
        episodes_total: 28, title: e.title, poster_url: e.poster_url, updated_at: new Date().toISOString() };
      server.history = [history, ...server.history.filter(h => h.mal_id !== MAL)];
      fanOut({ type: "personal", what: "watch", mal_id: MAL, history, activity: true });
    }

    async function open(name, path, { voice = false } = {}) {
      const page = await ctx.newPage();
      const tab = { name, page, sockets: [], errors: [], gets: [] };
      tabs.push(tab);
      page.on("pageerror", e => tab.errors.push(String(e.message).slice(0, 200)));
      page.on("request", r => { if (r.method() === "GET") tab.gets.push(new URL(r.url()).pathname); });
      await accountMocks(server)(page);
      await page.route(CHAT_ROUTE, chatRoute(chatDb({ me: null })));
      await page.route(/\/src\/(search|episodes|dubs|videos)\?/, route => {
        const kind = new URL(route.request().url()).pathname.split("/").pop();
        const body = kind === "search" ? [{ key: "qa-frieren", title: "Sousou no Frieren", mal_id: MAL, year: 2023 }]
          : kind === "episodes" ? EPISODES : !voice ? []
          : kind === "dubs" ? VOICE : [{ url: KODIK, quality: null, type: "iframe", headers: {}, source_name: "qa" }];
        return route.fulfill({ json: body });
      });
      await page.route(/\/seria\/1\/qa-progress\/720p/, route =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: FAKE }));
      await page.route(/\/account\/lists\/progress-event$/, route => {
        progressEvent(name, JSON.parse(route.request().postData() || "{}"));
        return route.fulfill({ json: { applied: [], entry: {} } });
      });
      await page.routeWebSocket(/\/ws$/, ws => {
        tab.sockets.push(ws);
        ws.onMessage(m => { if (JSON.parse(String(m)).type === "ping") ws.send(JSON.stringify({ type: "pong" })); });
        ws.onClose(() => { tab.sockets = tab.sockets.filter(x => x !== ws); });
        ws.send(JSON.stringify({ type: "hello", user_id: USER.id, status: STATUS }));
      });
      await page.goto(SITE + path, { waitUntil: "domcontentloaded" });
      return tab;
    }
    // Подставной кадр в окне плеера вкладки, когда его документ готов слушать сценарий; нет за 30 с — null
    async function fake(tab) {
      for (const end = Date.now() + 30000; Date.now() < end; await sleep(250)) {
        const frame = tab.page.frames().find(f => /\/seria\/1\/qa-progress\//.test(f.url()));
        if (frame && await frame.evaluate(() => typeof window.say === "function").catch(() => false)) return frame;
      }
      return null;
    }
    const say = (frame, key, value) => frame.evaluate(([k, v]) => window.say(k, v), [key, value]);
    const rows = page => page.$$eval("#avEpisodesList .ep-row.watched", list => list.map(r => Number(r.dataset.num)));
    const tiles = page => page.$$eval("#avContinuePage .av-card-wrap", list => list.map(w =>
      `${w.dataset.mal}:${w.querySelector(".tile-flag")?.textContent || ""}`));
    const count = (tab, path) => tab.gets.filter(p => p === path).length;
    const PROGRESS = `/account/progress/${MAL}`;

    const a = await open("A", `/anime/${MAL}`);
    const c = await open("C", "/my/continue");
    const d = await open("D", `/anime/${MAL}`, { voice: true });
    const b = await open("B", `/anime/${MAL}`, { voice: true });
    const [dFrame, bFrame] = await Promise.all([fake(d), fake(b)]);
    await a.page.waitForSelector("#avEpisodesList .ep-row", { timeout: 30000 }).catch(() => {});
    await c.page.waitForSelector("#avContinuePage", { timeout: 15000 }).catch(() => {});
    await check(a.page, "progress live: B and D play the fake Kodik, A has the episode list, C the «Продолжить просмотр» page",
      !!dFrame && !!bFrame && (await a.page.$$("#avEpisodesList .ep-row")).length === 28 && !!(await c.page.$("#avContinuePage")),
      JSON.stringify({ d: !!dFrame, b: !!bFrame }));
    if (dFrame && bFrame) {
      // D играет 1-ю серию с 10-й минуты и не останавливается
      await say(dFrame, "kodik_player_play");
      await dFrame.evaluate(() => window.run(600, 1420));
      const playing = await until(async () => (await watchOf(d.page))?.duration === 1420);
      await settle(a.page, 500);
      const before = { A: count(a, PROGRESS), B: count(b, PROGRESS), D: count(d, PROGRESS), C: count(c, "/account/history") };
      const tilesBefore = await tiles(c.page);

      // B досматривает 1-ю серию и встаёт на паузу: сервер шлёт кадр со строкой ленты всем вкладкам
      await say(bFrame, "kodik_player_play");
      await bFrame.evaluate(() => window.run(1414, 1420));
      const sent = await until(async () => server.events.some(e => e.startsWith("B ")));
      await bFrame.evaluate(() => window.halt());
      await say(bFrame, "kodik_player_pause");
      const marked = await until(async () => (await rows(a.page)).includes(1));
      const onTop = await until(async () => (await tiles(c.page))[0] === `${MAL}:2-я серия`);
      await settle(a.page, 1500);
      const after = { A: count(a, PROGRESS), B: count(b, PROGRESS), D: count(d, PROGRESS), C: count(c, "/account/history") };
      await check(a.page, "progress live: the episode finished in tab B is marked in tab A, which re-read the progress once",
        playing && sent && marked && after.A - before.A === 1, JSON.stringify({ playing, sent, marked, rows: await rows(a.page),
          before, after, events: server.events }));
      await shot(a.page, "progress-live-episodes-a");
      const tilesAfter = await tiles(c.page);
      await check(c.page, "progress live: «Продолжить просмотр» in tab C shows the title on top at once, on the next episode, without a request",
        onTop && tilesAfter.length === tilesBefore.length + 1 && after.C === before.C,
        JSON.stringify({ tilesBefore, tilesAfter, before: before.C, after: after.C }));
      await shot(c.page, "progress-live-continue-c");
      const own = await watchOf(d.page);
      const resume = await d.page.$("#avEpInfo .sp-resume");
      await check(d.page, "progress live: tab D, playing the title, takes neither the frame nor a re-read: its episode and point stay",
        after.D === before.D && own?.ep === 1 && own.time > 600 && own.time < 1000 && !resume,
        JSON.stringify({ own, resume: !!resume, before: before.D, after: after.D }));
      await check(b.page, "progress live: tab B, which finished the episode and still plays, re-read nothing",
        after.B === before.B && sent, JSON.stringify({ before: before.B,
          after: after.B, events: server.events }));
    }
    const errors = tabs.flatMap(t => t.errors.map(m => `${t.name}: ${m}`));
    await check(null, "progress live: no page errors in any tab", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
