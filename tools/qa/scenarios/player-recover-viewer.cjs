/*
 * Сценарий QA «player-recover-viewer» — зритель во время сбоя нашего плеера (находки проверки 28.11 в Chrome):
 *   пауза при плашке — показ вернулся и стоит на паузе у той же секунды, ▶ видна;
 *   перемотка ползунком при плашке — показ идёт с новой точки;
 *   отказ страницы (сервер не отвечает) — «Видео не загрузилось» на плашке, перемотка и настоящий клик по
 *   «Продолжить» (кнопку ничто не заслоняет) — показ с новой точки;
 *   первый байт через 20 с — видео просто начинает играть: ни плашки, ни пересоздания кадра.
 * Нужен источник с нашим кадром и mp4 (у «Фрирен» — CVH). Сам сбой — player-recover.
 *
 * Автор: Чепела Даниил Максимович.
 */
const { check, shot } = require("../lib.cjs");
const { playAt } = require("../chat-page.cjs");
const { PROXY, SEEK, state, resumedNear, plateShows, detail, sameFrame, start, seek, seekBar, holdProxy } =
  require("../recover-page.cjs");

const PLATE = "Восстанавливаем видео…";
const durationOf = (frame) => frame.evaluate(() => document.querySelector("video").duration || 1440);

module.exports = {
  async playerRecoverViewer(browser) {
    // Пауза при плашке: зависло после перемотки, плашка, зритель — пауза; запросы отпустили — показ стоит на паузе
    let t = await start(browser, "viewer pause");
    if (t) {
      const proxy = await holdProxy(t.page);
      proxy.hold();
      await seek(t.frame, SEEK);
      await check(t.page, "viewer pause: the plate shows", await plateShows(t.page, t.frame, PLATE, 30000));
      await t.frame.evaluate(() => document.getElementById("av-toggle").click());  // панель могла спрятаться
      await proxy.release();
      const s = await resumedNear(t.page, SEEK, 60000, true);
      await check(t.page, "viewer pause: back at 11:40 and paused, ▶ shown", !!s.frame && s.start, detail(s));
      await t.ctx.close();
    }

    // Перемотка при плашке: ползунок на 16:40 — показ оттуда
    t = await start(browser, "viewer seek");
    if (t) {
      const duration = await durationOf(t.frame);
      const proxy = await holdProxy(t.page);
      proxy.hold();
      await seek(t.frame, SEEK);
      await plateShows(t.page, t.frame, PLATE, 30000);
      await seekBar(t.frame, 1000, duration);
      await proxy.release();
      const s = await resumedNear(t.page, 1000, 60000);
      await check(t.page, "viewer seek: the seek during the plate is where the show goes on", !!s.frame, detail(s));
      await t.ctx.close();
    }

    // Отказ: старому кадру — 500, проверка сервера (/health) не доходит; перемотка на 16:40 и клик по «Продолжить»
    t = await start(browser, "viewer refusal");
    if (t) {
      const duration = await durationOf(t.frame);
      const fail = (route) => route.fulfill({ status: 500, body: "" });
      await t.page.route(PROXY, fail);
      await t.page.route(/\/health(\?|$)/, (route) => route.abort("connectionrefused"));
      await seek(t.frame, SEEK);
      const refused = await plateShows(t.page, t.frame, "Видео не загрузилось", 40000);
      await check(t.page, "viewer refusal: «Видео не загрузилось» on the plate", refused, detail(await state(t.frame)));
      await t.page.locator(".player-frame")
        .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await shot(t.page, "player-recover-refused");
      await t.page.unroute(PROXY, fail);
      await seekBar(t.frame, 1000, duration);
      let clicked = true;
      await t.frame.locator("#av-start").click({ timeout: 5000 }).catch(() => { clicked = false; });
      await check(t.page, "viewer refusal: «Продолжить» takes a real click", clicked);
      const s = await resumedNear(t.page, 1000, 40000);
      await check(t.page, "viewer refusal: the show goes on from 16:40", !!s.frame, detail(s));
      await check(t.page, "viewer refusal: no page errors", !t.errors.length, t.errors.join(" | "));
      await t.ctx.close();
    }

    // Медленный первый байт: каждый запрос к /player/proxy отвечает через 20 с — видео начинает играть само
    t = await start(browser, "viewer slow start", { play: false });
    if (t) {
      await t.page.route(PROXY, (route) => new Promise((resolve) => setTimeout(resolve, 20000))
        .then(() => route.continue()).catch(() => {}));
      await playAt(t.frame, 100);
      const s = await resumedNear(t.page, 100, 50000);
      await check(t.page, "viewer slow start: plays after a 20 s first byte", !!s.frame, detail(s));
      await check(t.page, "viewer slow start: no plate and the same frame window",
        !(await state(t.frame))?.plate && await sameFrame(t.page));
      await t.ctx.close();
    }
  },
};
