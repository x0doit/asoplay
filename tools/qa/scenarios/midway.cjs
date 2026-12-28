/*
 * Сценарий QA «midway» — переход к другому плееру посреди серии (js/player/midway.js, H2.1 шаг 1): наш кадр второй
 * раз за 10 минут просит пересоздать его — страница переходит к другой озвучке с той же секунды:
 * - просьбы шлём из настоящего нашего кадра (CVH или VK у «Фрирен»): первая — пересоздание (своя проверка: старое
 *   окно отключено, новое с тем же адресом), вторая (time 600, play) — переход: адрес кадра другой, плашка
 *   «Переключили на «…» с 10:00» (или ««…» — с начала (вы были на 10:00)» у плеера без перемотки), новый плеер
 *   перемотан на 600; снимки плашки — компьютер (светлая) и телефон (тёмная);
 * - вторая просьба с play: false (зритель на паузе) — перехода нет, кадр тот же;
 * - вкладка скрыта — перехода нет, пока она скрыта.
 * Перемотки ловит скрипт, который Playwright ставит в каждый документ: команду seek нашему кадру (кадру библиотеки,
 * через его порт) и API Kodik (seek); он и прочее общее с midway-retry («некуда» и «Повторить») — в
 * tools/qa/midway-page.cjs.
 * Гостем; к серверу — те же запросы, что у зрителя.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { check, shot, settle } = require("../lib.cjs");
const { ours, base, open, look, frameOf, until, ask, rebuilt } = require("../midway-page.cjs");

const PLATE = /^(Переключили на «.+» с 10:00|«.+» — с начала \(вы были на 10:00\))$/;

module.exports = {
  async midway(browser) {
    for (const [device, viewport, colorScheme] of [["desktop", { width: 1440, height: 900 }, "light"],
      ["phone", { width: 390, height: 844 }, "dark"]]) {
      const t = await open(browser, { viewport, colorScheme });
      const src = await rebuilt(t, device);
      if (!src) {
        await t.ctx.close();
        continue;
      }
      await ask(t.page, src);
      const now = await until(t.page, n => !!n.notice && base(n.src) !== base(src), 30000);
      if (now.notice) {
        await t.page.locator("#artplayer").scrollIntoViewIfNeeded().catch(() => {});
        await shot(t.page, `midway-notice-${device}-${colorScheme}`);
      }
      await settle(t.page, 2000);
      const seeksOf = async () => {
        const fr = frameOf(t.page, now.src);
        return fr ? fr.evaluate(() => window.__qaSeeks || []).catch(() => []) : [];
      };
      let seeks = await seeksOf();
      const seekable = /^Переключили/.test(now.notice);
      // Kodik перематывают после его старта (отложенная перемотка): без жеста он может не пойти — клик по плееру
      if (seekable && !ours(now.src) && !seeks.includes(600)) {
        const box = await t.page.locator("#artplayer").boundingBox();
        if (box) await t.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await settle(t.page, 5000);
        seeks = await seeksOf();
      }
      const switched = base(now.src) !== base(src) && PLATE.test(now.notice);
      await check(t.page, `midway ${device}: the second request switches from the same second`,
        switched && (!seekable || seeks.includes(600)),
        `${now.notice || "no notice"} | seeks ${JSON.stringify(seeks)} | ${ours(now.src) ? "our" : "other"} player`);
      await check(t.page, `midway ${device}: no page errors`, !t.errors.length, t.errors.join(" | "));
      await t.ctx.close();
    }

    // Зритель на паузе: вторая просьба с play: false — перехода нет
    const paused = await open(browser, { viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    const pSrc = await rebuilt(paused, "paused");
    if (pSrc) await ask(paused.page, pSrc, { play: false });
    await settle(paused.page, 6000);
    const pNow = await look(paused.page);
    // Сверяем только отсутствие плашки перехода: второе пересоздание по старому пути своей плашки не держит, но
    // и случайная чужая плашка не даст здесь ложной красной
    await check(paused.page, "midway: paused — no switch",
      !!pSrc && base(pNow.src) === base(pSrc) && !/^Переключили|с начала/.test(pNow.notice),
      `${pNow.notice || "no notice"} | ${pSrc ? "same frame: " + (base(pNow.src) === base(pSrc)) : "no our frame"}`);
    await paused.ctx.close();

    // Вкладка скрыта: перехода нет, пока она скрыта
    const hidden = await open(browser, { viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    const hSrc = await rebuilt(hidden, "hidden");
    await hidden.page.evaluate(() => Object.defineProperty(document, "visibilityState",
      { configurable: true, get: () => "hidden" }));
    if (hSrc) await ask(hidden.page, hSrc);
    await settle(hidden.page, 6000);
    const hNow = await look(hidden.page);
    await check(hidden.page, "midway: hidden tab — no switch while hidden",
      !!hSrc && base(hNow.src) === base(hSrc) && !/^Переключили|с начала/.test(hNow.notice),
      `${hNow.notice || "no notice"} | ${hSrc ? "same frame: " + (base(hNow.src) === base(hSrc)) : "no our frame"}`);
    await check(hidden.page, "midway: no page errors (paused, hidden)", !paused.errors.length && !hidden.errors.length,
      [...paused.errors, ...hidden.errors].join(" | "));
    await hidden.ctx.close();
  },
};
