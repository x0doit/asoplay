/*
 * Сценарий QA «player-recover» — показ нашего плеера после сбоя (задача владельца 28.11: «может на середине серии
 * просто остановиться»). Видео идёт с 1:40, зритель перематывает на 11:40, и запросы видео к /player/proxy:
 *   обрыв — полсекунды отвечают 500: кадр сам берёт тот же источник и продолжает с 11:40, окно кадра то же;
 *   ссылки мертвы — старому кадру всё время 500: страница пересоздаёт кадр, новый продолжает с 11:40, звук как был;
 *   зависание — запрос не отвечает: плашка «Восстанавливаем видео…» (снимок владельцу), потом показ. После перемотки
 *   кадр ждёт первые данные 45 с (AsoPlayer, instance/13-recover.js: START_MS), а не 15 с, как в середине показа.
 * Везде — без ошибок страницы. Нужен источник с нашим кадром и mp4 (у «Фрирен» — CVH). Зритель во время сбоя —
 * player-recover-viewer.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { check, shot } = require("../lib.cjs");
const { PROXY, SEEK, state, resumedNear, plateShows, detail, sameFrame, start, seek, holdProxy } =
  require("../recover-page.cjs");

module.exports = {
  async playerRecover(browser) {
    // Обрыв: полсекунды после перемотки — 500, первая попытка кадра (через 1 с) уже проходит
    let t = await start(browser, "break");
    if (t) {
      let failUntil = 0;
      await t.page.route(PROXY, (route) => (Date.now() < failUntil
        ? route.fulfill({ status: 500, body: "" }) : route.continue()));
      failUntil = Date.now() + 500;
      await seek(t.frame, SEEK);
      const s = await resumedNear(t.page, SEEK, 20000);
      await check(t.page, "break: the show continues from 11:40", !!s.frame, detail(s));
      await check(t.page, "break: the same frame window took it back itself", await sameFrame(t.page), detail(s));
      await check(t.page, "break: no page errors", !t.errors.length, t.errors.join(" | "));
      await t.ctx.close();
    }

    // Мёртвые ссылки: старому кадру — всегда 500, новому — как есть. Страница пересоздаёт кадр, звук как был
    t = await start(browser, "rebuild");
    if (t) {
      const old = t.frame;
      const before = await state(old);
      const sandbox = await t.page.evaluate(() => document.querySelector(".player-frame").getAttribute("sandbox"));
      let armed = false;
      await t.page.route(PROXY, (route) => {
        let fromOld = false;
        try { fromOld = route.request().frame() === old; } catch (_) {}
        return armed && fromOld ? route.fulfill({ status: 500, body: "" }) : route.continue();
      });
      armed = true;
      await seek(old, SEEK);
      // Сразу после перемотки старый кадр уже стоит на 11:40 и «идёт» — ждём сначала новое окно, потом показ в нём
      for (let waited = 0; waited < 60000 && await sameFrame(t.page); waited += 500) await t.page.waitForTimeout(500);
      const s = await resumedNear(t.page, SEEK, 40000);
      await check(t.page, "rebuild: a new frame continues from 11:40", !!s.frame && s.frame !== old, detail(s));
      await check(t.page, "rebuild: the page made a new frame window", !(await sameFrame(t.page)));
      await check(t.page, "rebuild: the window keeps its sandbox",
        sandbox === await t.page.evaluate(() => document.querySelector(".player-frame").getAttribute("sandbox")));
      await check(t.page, "rebuild: the sound is as it was (muted, the same volume)",
        s.muted === before.muted && s.volume === before.volume,
        `before ${before.muted}/${before.volume}, now ${s.muted}/${s.volume}`);
      await check(t.page, "rebuild: no page errors", !t.errors.length, t.errors.join(" | "));
      await t.ctx.close();
    }

    // Зависание: запросы после перемотки молчат — через 15 с кадр берёт источник заново (снимок плашки), потом
    // запросы отпускаем
    t = await start(browser, "stall");
    if (t) {
      const proxy = await holdProxy(t.page);
      proxy.hold();
      await seek(t.frame, SEEK);
      const plate = await plateShows(t.page, t.frame, "Восстанавливаем видео…", 60000);
      await check(t.page, "stall: after 45 s the plate «Восстанавливаем видео…» shows", plate,
        detail(await state(t.frame)));
      await t.page.locator(".player-frame")
        .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await shot(t.page, "player-recover-plate");
      await proxy.release();
      const s = await resumedNear(t.page, SEEK, 60000);
      await check(t.page, "stall: the show continues from 11:40", !!s.frame, detail(s));
      await check(t.page, "stall: the same frame window", await sameFrame(t.page));
      await check(t.page, "stall: no page errors", !t.errors.length, t.errors.join(" | "));
      await t.ctx.close();
    }
  },
};
