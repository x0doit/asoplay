/*
 * Сценарий QA «watching-pause» — «смотрит» друзьям на паузе (js/player/autonext.js, presenceWatching в js/app.js) на
 * подставном кадре Kodik, как в silence.cjs: первой озвучке «Торадоры» /src/videos даёт кадр Kodik с путём серии, его
 * документ отдаёт сценарий, и сигналы — те же ключи, что у настоящего Kodik, — кадр шлёт по команде сценария.
 * Вошедший (подменённый /auth/me), /ws — заглушка, кадры вкладки копятся, чат серии — на подмене /comments
 * (chat-mock.cjs). Часы страницы (page.clock) после загрузки
 * стоят и идут только скачками сценария: на скачке каждый таймер срабатывает не больше раза, поэтому сторож тишины
 * Kodik не переключает кадр.
 * - пуск и время → кадр watching с тайтлом;
 * - пауза → через 9 с кадра watching: null ещё нет, через 11 с он есть;
 * - пуск → watching с тайтлом сразу, часы не двигались;
 * - пауза на 3 с и пуск → и 12 с спустя кадра watching: null не было;
 * - минута паузы → ни одного запроса прогресса (событие и позиция);
 * - пауза дольше полутора минут и пуск → watching с тайтлом на первом сигнале времени, часы не двигались.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, accountMocks, check, liveSocket, watchConsole } = require("../lib.cjs");
const { chatDb, chatRoute, CHAT_ROUTE } = require("../chat-mock.cjs");
const { routeFetch } = require("../local-names.cjs");

const MAL = 4224;
const TITLE = `/anime/${MAL}-toradora/`;
// Kodik с путём серии страница открывает напрямую по этому пути с нашего хоста (js/player/frame.js)
const KODIK = "https://kodikplayer.com/seria/1/qa-watch/720p";
const FAKE = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><script>
window.say = (key, value) => parent.postMessage({ key, value }, "*");
</script>`;
const PROGRESS = /^(POST \/account\/lists\/progress-event|PUT \/account\/progress\/)/;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Тайтл вошедшим: первая озвучка (не субтитры) каждого ответа /src/dubs — подставной Kodik
async function open(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "ru-RU" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
  watchConsole(page, errors, "watching-pause");
  const account = { calls: [] };
  await accountMocks(account)(page);
  const live = await liveSocket(page, USER.id);
  await page.route(CHAT_ROUTE, chatRoute(chatDb({ me: null })));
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
      body: JSON.stringify([{ url: KODIK, quality: null, type: "iframe", headers: {}, source_name: "qa" }]) });
  });
  await page.route(/\/seria\/1\/qa-watch\/720p/, route =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: FAKE }));
  await page.clock.install();
  await page.goto(SITE + TITLE, { waitUntil: "domcontentloaded" });
  return { ctx, page, errors, account, live };
}

// Подставной кадр в окне плеера, когда его документ готов слушать сценарий (до ms), иначе null
async function fakeFrame(page, ms) {
  for (let i = 0; i < ms / 250; i++) {
    const frame = page.frames().find(f => /\/seria\/1\/qa-watch\//.test(f.url()));
    if (frame && await frame.evaluate(() => typeof window.say === "function").catch(() => false)) return frame;
    await sleep(250);
  }
  return null;
}

module.exports = {
  async watchingPause(browser) {
    const { ctx, page, errors, account, live } = await open(browser);
    const frame = await fakeFrame(page, 30000);
    await check(page, "watching-pause: the fake Kodik is the player", !!frame,
      frame ? "" : (await page.evaluate(() => document.querySelector("#artplayer iframe")?.src || "no frame")));
    if (frame) {
      const say = (key, value) => frame.evaluate(([k, v]) => window.say(k, v), [key, value]);
      // Скачок часов страницы и время на кадры /ws и ответ на ping
      const jump = async ms => { await page.clock.fastForward(ms); await sleep(300); };
      const watching = from => live.frames.slice(from).filter(f => f.type === "watching");
      const shown = list => list.map(f => f.mal_id ?? "null").join(" → ") || "none";
      // Ждать кадров watching с from, пока cond не правда, до ms по настоящим часам; ответ — эти кадры
      const frames = async (from, cond, ms = 1500) => {
        for (let i = 0; i < ms / 100 && !cond(watching(from)); i++) await sleep(100);
        return watching(from);
      };
      const titled = f => f.mal_id === MAL && !!f.title;
      const nulls = list => list.filter(f => f.mal_id == null).length;
      // Пуск серии старше 5 с — время идёт в точку просмотра (js/player/autonext.js); дальше часы стоят
      await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 6000);
      let from = live.frames.length;
      await say("kodik_player_play");
      await say("kodik_player_time_update", 600);
      await jump(1000);
      await say("kodik_player_time_update", 601);
      let got = await frames(from, list => list.some(titled));
      await check(page, "watching-pause: play and time — «watching» with the title", got.some(titled) && !nulls(got),
        shown(got));

      from = live.frames.length;
      await say("kodik_player_pause");
      await jump(9000);
      const at9 = watching(from);
      await jump(2000);
      got = await frames(from, list => nulls(list) > 0);
      await check(page, "watching-pause: paused — no «watching: null» at 9 s, one by 11 s",
        !nulls(at9) && nulls(got) === 1 && got.length === 1, `9 s: ${shown(at9)} | 11 s: ${shown(got)}`);

      from = live.frames.length;
      const asked = Date.now();
      await say("kodik_player_play");
      got = await frames(from, list => list.some(titled));
      await check(page, "watching-pause: play after the pause — «watching» with the title at once, the clock still",
        got.length === 1 && titled(got[0]), `${shown(got)} in ${Date.now() - asked} ms`);

      from = live.frames.length;
      await say("kodik_player_time_update", 602);
      await say("kodik_player_pause");
      await jump(3000);
      await say("kodik_player_play");
      await say("kodik_player_time_update", 603);
      await jump(12000);
      got = watching(from);
      await check(page, "watching-pause: a 3 s pause — no «watching: null», 12 s after play neither", !got.length,
        shown(got));

      await say("kodik_player_pause");
      await jump(11000);
      const before = account.calls.filter(c => PROGRESS.test(c)).length;
      await jump(60000);
      const during = account.calls.filter(c => PROGRESS.test(c)).slice(before);
      await check(page, "watching-pause: a minute of pause — no progress requests", !during.length,
        during.join(" | ") || `${before} before the minute`);

      await jump(10000);  // с последнего сигнала времени — больше полутора минут
      from = live.frames.length;
      await say("kodik_player_play");
      await sleep(300);
      const onPlay = watching(from);
      await say("kodik_player_time_update", 604);
      got = await frames(from, list => list.some(titled));
      await check(page, "watching-pause: play after 90 s of quiet — «watching» with the title on the first time, the clock still",
        !onPlay.length && got.length === 1 && titled(got[0]), `on play: ${shown(onPlay)} | after the time: ${shown(got)}`);
    }
    await check(page, "watching-pause: no page errors", !errors.length, errors.join(" | "));
    await ctx.close();
  },
};
