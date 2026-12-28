/*
 * Сценарий QA «silence» — сторож тишины у Kodik (js/player/silence.js) на подставном кадре. Первой озвучке
 * «Торадоры» /src/videos даёт кадр Kodik с путём серии, его документ отдаёт сценарий: play, время 600, 601 и 602 по
 * секунде, дальше молчит (сообщения — как у настоящего Kodik, наблюдение 23.12):
 * - видео шло и замолчало — через 30 с переход с той же секунды: кадр другой, плашка «Переключили на «…» с 10:02»
 *   (или ««…» — с начала (вы были на 10:02)» у плеера без перемотки), «Видео пока не найдено» нет; снимок плашки —
 *   компьютер, светлая тема;
 * - зритель поставил паузу (kodik_player_pause после 602) — и через 40 с перехода нет, кадр тот же.
 * Обе страницы открыты сразу: ждать тишину дважды незачем. Гостем; к серверу — те же запросы, что у зрителя.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, check, shot, liveSocket, watchConsole } = require("../lib.cjs");
const { routeFetch } = require("../local-names.cjs");

const TITLE = "/anime/4224-toradora/";
// Kodik с путём серии страница открывает напрямую по этому пути с нашего хоста (js/player/frame.js)
const KODIK = kind => `https://kodikplayer.com/seria/1/qa-${kind}/720p`;
const fake = url => /\/seria\/1\/qa-/.test(String(url || ""));
const PLATE = /^(Переключили на «.+» с 10:02|«.+» — с начала \(вы были на 10:02\))$/;
// Документ подставного Kodik: play, время по секунде, у paused — пауза, дальше тишина
const FAKE = kind => `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><script>
const say = (key, value) => parent.postMessage({ key, value }, "*");
setTimeout(() => say("kodik_player_play"), 300);
[600, 601, 602].forEach((t, i) => setTimeout(() => say("kodik_player_time_update", t), 1000 + i * 1000));
${kind === "paused" ? 'setTimeout(() => say("kodik_player_pause"), 3500);' : ""}
</script>`;

// Тайтл гостем: первая озвучка (не субтитры) каждого ответа /src/dubs — подставной Kodik kind; loaded() — когда
// страница взяла его документ (мс, 0 — ещё нет)
async function open(browser, kind) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", locale: "ru-RU" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
  watchConsole(page, errors, "silence");
  await liveSocket(page, null);
  const firsts = new Set();
  await page.route(/\/src\/dubs\?/, async route => {
    const resp = await routeFetch(route);
    const list = await resp.json().catch(() => []);
    const voice = (list || []).find(d => !/субтитры/i.test(d.name || ""));
    if (voice) firsts.add(voice.key);
    await route.fulfill({ response: resp, json: list });
  });
  await page.route(/\/src\/videos\?/, async route => {
    if (!firsts.has(new URL(route.request().url()).searchParams.get("key"))) return route.continue();
    await route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify([{ url: KODIK(kind), quality: null, type: "iframe", headers: {}, source_name: "qa" }]) });
  });
  let loadedAt = 0;
  await page.route(new RegExp(`/seria/1/qa-${kind}/720p`), route => {
    loadedAt = Date.now();
    return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: FAKE(kind) });
  });
  await page.goto(SITE + TITLE, { waitUntil: "domcontentloaded" });
  return { ctx, page, errors, loaded: () => loadedAt };
}

// Адрес кадра в окне плеера, плашка поверх плеера и «Видео пока не найдено»
const look = page => page.evaluate(() => ({
  src: document.querySelector("#artplayer iframe")?.src || "",
  notice: document.querySelector("#artplayer .player-shot-notice")?.textContent || "",
  unavailable: document.querySelector("#avPlayerOverlay:not(.hide) .unavail-title")?.textContent || "",
}));
// Ждать, пока cond(look) не станет правдой, до ms; ответ — последний look
async function until(page, cond, ms) {
  let now = await look(page);
  for (let i = 0; i < ms / 250 && !cond(now); i++) {
    await page.waitForTimeout(250);
    now = await look(page);
  }
  return now;
}

module.exports = {
  async silence(browser) {
    const went = await open(browser, "went");
    const paused = await open(browser, "paused");
    const [a, b] = await Promise.all([went, paused].map(t => until(t.page, n => fake(n.src), 30000)));
    await check(went.page, "silence: the fake Kodik is the first player on both pages", fake(a.src) && fake(b.src),
      `${a.src || "no frame"} | ${b.src || "no frame"}`);
    if (fake(a.src) && fake(b.src)) {
      // Тишина после 602 — переход через 30 с; плашку ловим, пока она видна
      const now = await until(went.page, n => !!n.notice && !fake(n.src), 60000);
      const after = went.loaded() ? (Date.now() - went.loaded()) / 1000 : 0;
      if (now.notice) {
        await went.page.locator("#artplayer").scrollIntoViewIfNeeded().catch(() => {});
        await shot(went.page, "silence-notice-desktop-light");
      }
      await check(went.page, "silence: Kodik went quiet mid-episode — the switch from the same second with the plate",
        !fake(now.src) && PLATE.test(now.notice) && !now.unavailable && after >= 30,
        `${now.notice || "no notice"} | ${after.toFixed(1)} s after the frame | ${now.unavailable || "no plate"}`);
      // Пауза: 40 с после документа кадра — перехода нет
      const left = 40000 - (Date.now() - paused.loaded());
      if (left > 0) await paused.page.waitForTimeout(left);
      const p = await look(paused.page);
      await check(paused.page, "silence: paused by the viewer — no switch", fake(p.src) && !p.notice && !p.unavailable,
        `${p.notice || "no notice"} | ${fake(p.src) ? "the same fake frame" : p.src}`);
    }
    await check(went.page, "silence: no page errors", !went.errors.length && !paused.errors.length,
      [...went.errors, ...paused.errors].join(" | "));
    await went.ctx.close();
    await paused.ctx.close();
  },
};
