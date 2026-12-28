/*
 * Сценарий QA «player-recover-viewer» — зритель во время сбоя нашего плеера (находки проверки 28.11 в Chrome):
 *   пауза при плашке — показ вернулся и стоит на паузе у той же секунды, ▶ видна;
 *   перемотка ползунком при плашке — показ идёт с новой точки;
 *   отказ (сервер не отвечает и за 40 с не вернулся) — «Видео не загрузилось» на плашке, перемотка и настоящий клик по
 *   «Продолжить» (кнопку ничто не заслоняет) — показ с новой точки;
 *   первый байт через 20 с — видео просто начинает играть: ни плашки, ни пересоздания кадра;
 *   сервер пропал (запросы видео и /health/live обрываются) — «Нет связи с сервером», вернулся — показ сам с той же
 *   секунды и в том же окне кадра.
 * Нужен источник с нашим кадром и mp4 (у «Фрирен» — CVH). Сам сбой — player-recover.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { check, shot } = require("../lib.cjs");
const { playAt } = require("../chat-page.cjs");
const { PROXY, SEEK, state, resumedNear, plateShows, detail, sameFrame, start, seek, seekBar, holdProxy } =
  require("../recover-page.cjs");

const PLATE = "Восстанавливаем видео…";
const LIVE = /\/health\/live(\?|$)/;  // живость сервера, ею страница проверяет кадр
const durationOf = (frame) => frame.evaluate(() => document.querySelector("video").duration || 1440);

module.exports = {
  async playerRecoverViewer(browser) {
    // Пауза при плашке: зависло после перемотки, плашка, зритель — пауза; запросы отпустили — показ стоит на паузе
    let t = await start(browser, "viewer pause");
    if (t) {
      const proxy = await holdProxy(t.page);
      proxy.hold();
      await seek(t.frame, SEEK);
      // После перемотки кадр ждёт первые данные 45 с (AsoPlayer, instance/13-recover.js: START_MS) — плашка позже,
      // ждём до 60 с
      await check(t.page, "viewer pause: the plate shows", await plateShows(t.page, t.frame, PLATE, 60000));
      await t.frame.evaluate(() => document.querySelector(".ap-toggle").click());  // панель могла спрятаться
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

    // Отказ: старому кадру — 500, живость сервера не доходит — «Нет связи с сервером», через 30 + 10 с отказ;
    // перемотка на 16:40 и клик по «Продолжить»
    t = await start(browser, "viewer refusal");
    if (t) {
      const duration = await durationOf(t.frame);
      const fail = (route) => route.fulfill({ status: 500, body: "" });
      await t.page.route(PROXY, fail);
      const refuse = (route) => route.abort("connectionrefused");
      await t.page.route(LIVE, refuse);
      await seek(t.frame, SEEK);
      const refused = await plateShows(t.page, t.frame, "Видео не загрузилось", 90000);
      await check(t.page, "viewer refusal: «Видео не загрузилось» on the plate", refused, detail(await state(t.frame)));
      await t.page.locator(".player-frame")
        .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await shot(t.page, "player-recover-refused");
      await t.page.unroute(PROXY, fail);
      await t.page.unroute(LIVE, refuse);
      await seekBar(t.frame, 1000, duration);
      let clicked = true;
      await t.frame.locator(".ap-start").click({ timeout: 5000 }).catch(() => { clicked = false; });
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

    // Сервер пропал: видео и /health/live обрываются — «Нет связи с сервером» (после перемотки — до 45 с бюджета прокси
    // и проверки); вернулся — показ сам, без пересоздания кадра
    t = await start(browser, "viewer server away");
    if (t) {
      const away = (route) => route.abort("connectionreset");
      await t.page.route(PROXY, away);
      await t.page.route(LIVE, away);
      await seek(t.frame, SEEK);
      const down = await plateShows(t.page, t.frame, "Нет связи с сервером", 70000);
      await check(t.page, "viewer server away: «Нет связи с сервером»", down, detail(await state(t.frame)));
      await t.page.unroute(PROXY, away);
      await t.page.unroute(LIVE, away);
      const s = await resumedNear(t.page, SEEK, 30000);
      await check(t.page, "viewer server away: back by itself from 11:40", !!s.frame, detail(s));
      await check(t.page, "viewer server away: the same frame window", await sameFrame(t.page));
      await t.ctx.close();
    }
  },
};
