/*
 * Сценарий QA «statusRecover» — ложные выводы плеера без повтора по живому соединению (js/player/status-watch.js,
 * H2 1c), на «Торадоре», гостем:
 * - /health и hello с пустым списком источников — не «Видео пока не найдено», а ожидание; кадр status с источниками —
 *   поиск и плеер;
 * - /health отвечает дольше 1,5 с, hello приходит через 6 с — не «Бэкенд не запущен»; hello с ok — поиск и плеер.
 * Состояние сервера в lib (STATUS) сценарий возвращает как было.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, STATUS, check, settle, watchConsole } = require("../lib.cjs");

const TITLE = "/anime/4224-toradora/";

// Страница тайтла с подменённым /health (sources — какие отдать, slow — пауза) и живым соединением, где hello
// приходит через helloAfter мс со статусом hello; frames(status) — кадр status во все открытые соединения
async function open(browser, { sources, slow = 0, helloAfter = 0, hello }) {
  const real = await (await fetch(SITE + "/health")).json();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "ru-RU" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
  watchConsole(page, errors, "statusRecover");
  await page.route(/\/health$/, async route => {
    if (slow) await new Promise(r => setTimeout(r, slow));
    await route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ ...real, sources: sources ?? real.sources }) }).catch(() => {});
  });
  const sockets = [];
  await page.routeWebSocket(/\/ws$/, ws => {
    sockets.push(ws);
    ws.onMessage(m => { if (JSON.parse(String(m)).type === "ping") ws.send(JSON.stringify({ type: "pong" })); });
    setTimeout(() => ws.send(JSON.stringify({ type: "hello", user_id: null, status: hello })), helloAfter);
  });
  await page.goto(SITE + TITLE, { waitUntil: "domcontentloaded" });
  const frames = status => sockets.forEach(ws => ws.send(JSON.stringify({ type: "status", status })));
  return { ctx, page, errors, real, frames };
}

// Плашка плеера («Видео пока не найдено», «Бэкенд не запущен») и есть ли кадр плеера
const look = page => page.evaluate(() => ({
  plate: document.querySelector("#avPlayerOverlay:not(.hide) .unavail-title")?.textContent || "",
  frame: !!document.querySelector("#artplayer iframe"),
}));

// Ждать кадр плеера до ms; плашки по пути — в seen
async function waitFrame(page, ms, seen) {
  for (let t = 0; t < ms; t += 250) {
    const now = await look(page);
    if (now.plate) seen.add(now.plate);
    if (now.frame) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

module.exports = {
  async statusRecover(browser) {
    const saved = { ...STATUS };
    try {
      // Пустой список источников: ждём, кадр status с источниками — поиск и плеер
      let t = await open(browser, { sources: [], hello: { ...STATUS, ok: true, sources: [] } });
      let seen = new Set();
      await waitFrame(t.page, 8000, seen);
      t.frames({ ok: true, sources: t.real.sources, vpn: !!t.real.vpn });
      const playedAfterStatus = await waitFrame(t.page, 40000, seen);
      await check(t.page, "statusRecover: an empty source list waits, and the status with sources brings the player",
        playedAfterStatus && !seen.size, [...seen].join(" | ") || "no plate");
      await check(t.page, "statusRecover: no page errors (empty list)", !t.errors.length, t.errors.join(" | "));
      await t.ctx.close();

      // /health молчит 2,5 с, hello через 6 с: не «Бэкенд не запущен», а поиск после hello
      const real = await (await fetch(SITE + "/health")).json();
      t = await open(browser, { slow: 2500, helloAfter: 6000,
        hello: { ok: true, sources: real.sources, vpn: !!real.vpn } });
      seen = new Set();
      const played = await waitFrame(t.page, 45000, seen);
      await check(t.page, "statusRecover: a slow /health is no «Бэкенд не запущен» — hello with ok brings the player",
        played && !seen.has("Бэкенд не запущен"), [...seen].join(" | ") || "no plate");
      await check(t.page, "statusRecover: no page errors (slow /health)", !t.errors.length, t.errors.join(" | "));
      await settle(t.page, 200);
      await t.ctx.close();
    } finally {
      Object.assign(STATUS, saved);
    }
  },
};
