/*
 * Сценарий QA «midway-retry» — переходить некуда (js/player/midway.js, H2.1; З44): у «Фрирен» одна озвучка (из
 * ответа /src/dubs остаётся первая не субтитры), тайтл находит один источник — чей /src/search первым ответил
 * непусто, у остальных поиск пуст. Первая просьба нашего кадра — пересоздание (проверка из midway); вторая (time 600,
 * play) — переход ищет у других источников и не находит: «Не получилось продолжить с 10:00» и «Повторить» в строке
 * статуса над плеером. Нажатие — прежнее окно кадра отключено, новое — с тем же адресом до # (тот же адрес в прежнем
 * окне браузер открыл бы без загрузки, как якорь), и новый кадр перемотан на 600 (его __qaSeeks). Серверу нужен не
 * один источник: с одним переход сразу отвечает «нет», и вторая просьба идёт прежним путём. Гостем.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { STATUS, check } = require("../lib.cjs");
const { routeFetch } = require("../local-names.cjs");
const { base, open, look, frameOf, ask, rebuilt } = require("../midway-page.cjs");

// Одна озвучка — первая не субтитры; тайтл — только у источника, чей поиск первым ответил непусто
async function nowhere(page) {
  await page.route(/\/src\/dubs\?/, async route => {
    const resp = await routeFetch(route);
    const list = await resp.json().catch(() => []);
    const voice = (list || []).find(d => !/субтитры/i.test(d.name || ""));
    await route.fulfill({ response: resp, json: voice ? [voice] : [] });
  });
  let only = null;
  await page.route(/\/src\/search\?/, async route => {
    const source = new URL(route.request().url()).searchParams.get("source");
    if (only && source !== only) return route.fulfill({ json: [] });
    const resp = await routeFetch(route);
    const list = await resp.json().catch(() => []);
    if (list?.length) only ||= source;
    await route.fulfill({ response: resp, json: only === source ? list : [] });
  });
}
// Строка статуса над плеером и «Повторить» в ней (слой статуса показан)
const overlay = page => page.evaluate(() => ({
  text: document.querySelector("#avPlayerOverlay:not(.hide) #avPlayerStatus")?.textContent || "",
  retry: !!document.querySelector("#avPlayerOverlay:not(.hide) .player-retry"),
}));

module.exports = {
  async midwayRetry(browser) {
    const t = await open(browser, { viewport: { width: 1440, height: 900 }, colorScheme: "light", routes: nowhere,
      tag: "midway-retry" });
    const src = await rebuilt(t, "nowhere");
    if (!src) {
      await t.ctx.close();
      return;
    }
    await ask(t.page, src);  // вторая просьба за 10 минут: time 600, play
    let now = await overlay(t.page);
    for (let i = 0; i < 120 && !(now.retry && /^Не получилось/.test(now.text)); i++) {  // до 30 с: поиск у источников
      await t.page.waitForTimeout(250);
      now = await overlay(t.page);
    }
    const gaveUp = now.text === "Не получилось продолжить с 10:00" && now.retry;
    await check(t.page, "midway nowhere: the second request ends in «Не получилось продолжить с 10:00» and «Повторить»",
      gaveUp, `${now.text || "no status"} | ${now.retry ? "retry" : "no retry"} | ${STATUS.sources.length} sources`);
    if (gaveUp) {
      const old = await t.page.$("#artplayer iframe");
      await t.page.click("#avPlayerOverlay .player-retry");
      let gone = false;
      for (let i = 0; i < 40 && !gone; i++) {  // до 10 с: окно заменено
        await t.page.waitForTimeout(250);
        gone = !(await t.page.evaluate(o => o?.isConnected, old).catch(() => false));
      }
      const after = await look(t.page);
      let seeks = [];
      for (let i = 0; i < 80 && !seeks.includes(600); i++) {  // до 20 с: новый кадр сказал frame-ready, перемотка
        await t.page.waitForTimeout(250);
        const fr = frameOf(t.page, after.src);
        seeks = fr ? await fr.evaluate(() => window.__qaSeeks || []).catch(() => []) : [];
      }
      const same = !!after.src && base(after.src) === base(src);
      await check(t.page, "midway nowhere: «Повторить» opens a new window with the same address and seeks to 10:00",
        gone && same && seeks.includes(600), `${gone ? "old window gone" : "old window still there"} | `
          + `${same ? "same address" : "another address"} | seeks ${JSON.stringify(seeks)}`);
    }
    await check(t.page, "midway nowhere: no page errors", !t.errors.length, t.errors.join(" | "));
    await t.ctx.close();
  },
};
