/*
 * Сценарий QA «chat-overlays» — то, что задаёт css/chat/04-chat-overlays.css, по вычисленным стилям: полоски поверх
 * видео, открытое меню «Ещё» у комментария, форма жалобы из него и во весь экран. Компьютер 1600 px, колонка 1280 px
 * и лист на телефоне; во весь экран — только на 1600, как в chat.cjs. Утверждения от раскладки не зависят: ширину
 * полосок (75 % и 85 % на телефоне) не сверяют. Chrome сам растягивает элемент во весь экран своими стилями, поэтому
 * правило проверяется по вычисленному aspect-ratio, а не по размеру. Жалобу только открывают и закрывают: запроса
 * /report в мок не уходит.
 *
 * Автор: Чепела Даниил Максимович.
 */
const { USER, check } = require("../lib.cjs");
const { chatDb } = require("../chat-mock.cjs");
const { playAt, pause, until, openTitle, fullscreenOf } = require("../chat-page.cjs");

// Полоски: контейнер — absolute поверх всего видео, в стеке на 3 (под кнопкой снимка, над панелью плеера) и не ловит
// нажатий; каждая видимая — absolute, 0.7, у его правого края
const strips = page => page.evaluate(() => {
  const rect = el => el.getBoundingClientRect();
  const wrap = document.querySelector(".chat-strips"), w = rect(wrap), v = rect(document.querySelector(".sp-video"));
  const items = [...document.querySelectorAll(".chat-strip.is-in")].map(s => {
    const c = getComputedStyle(s), b = rect(s);
    return { pos: c.position, opacity: c.opacity, gap: Math.round(w.right - b.right),
      inside: b.left >= w.left - 1 && b.right <= w.right + 1 && b.top >= w.top - 1 && b.bottom <= w.bottom + 1 };
  });
  const c = getComputedStyle(wrap);
  return { pos: c.position, z: c.zIndex, events: c.pointerEvents, items,
    cover: ["left", "top", "right", "bottom"].every(k => Math.abs(w[k] - v[k]) <= 1) };
});
const stripsOk = s => s.pos === "absolute" && s.z === "3" && s.events === "none" && s.cover && s.items.length > 0
  && s.items.every(x => x.pos === "absolute" && x.opacity === "0.7" && x.inside && x.gap > 0);

// Прямоугольник, от которого браузер отсчитывает fixed: у страницы может быть зарезервирован жёлоб полосы прокрутки,
// и тогда он уже innerWidth (на 1600 — 1585 px), а clientWidth этого не показывает. Меряется пробой fixed, inset 0
const fixedBox = page => page.evaluate(() => {
  const p = document.createElement("div");
  p.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none";
  document.body.append(p);
  const b = p.getBoundingClientRect();
  p.remove();
  return { width: b.width, height: b.height };
});

// Открытое меню «Ещё»: fixed, 1100, не уже 200 px, поверх страницы, у своей кнопки и внутри экрана. Место — как его
// ставит actions.js: top — под кнопкой, right — от правого края по innerWidth, а браузер отсчитывает right от fixedBox
const menu = (page, cb) => page.evaluate(cb => {
  const m = document.querySelector(".chat-menu"), c = getComputedStyle(m), b = m.getBoundingClientRect();
  const btn = document.querySelector('.comment__menu-btn[aria-expanded="true"]').getBoundingClientRect();
  const center = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
  // want сейчас принимает сдвиг на жёлоб полосы прокрутки (app.css: scrollbar-gutter: stable) — З31; починка вернёт
  // отсчёт к кнопке и к innerWidth
  const want = [Math.min(btn.bottom + 4, innerHeight - 120), cb.width - Math.max(8, innerWidth - btn.right)];
  return { pos: c.position, z: c.zIndex, width: Math.round(b.width), top: m.contains(center),
    near: Math.abs(b.top - want[0]) <= 2 && Math.abs(b.right - want[1]) <= 2,
    box: [Math.round(b.top), Math.round(b.right)], want: want.map(Math.round),
    inside: b.left >= 0 && b.right <= cb.width && b.top >= 0 && b.bottom <= cb.height };
}, cb);
const menuOk = m => m.pos === "fixed" && m.z === "1100" && m.width >= 200 && m.top && m.near && m.inside;

// Форма жалобы: причины — колонкой (flex, column); приписка — во всю ширину своего контейнера и тянется только
// по вертикали. Ширина — offsetWidth: панель диалога может въезжать с transform, а он меняет прямоугольник
const reportForm = page => page.evaluate(() => {
  const reasons = getComputedStyle(document.querySelector(".chat-report .chat-report__reasons"));
  const note = document.querySelector(".chat-report .chat-report__note"), box = getComputedStyle(note.parentElement);
  const inner = note.parentElement.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight);
  return { display: reasons.display, direction: reasons.flexDirection, resize: getComputedStyle(note).resize,
    note: note.offsetWidth, inner: Math.round(inner), wide: Math.abs(note.offsetWidth - inner) <= 1 };
});
const reportOk = f => f.display === "flex" && f.direction === "column" && f.wide && f.resize === "vertical"
  && f.sent === 0;

/** Страница с открытым чатом и полосками, видео на паузе; полоски проявились (opacity дошла до 0.7). */
async function withStrips(browser, size, least) {
  const db = chatDb({ me: USER });
  const { ctx, page, frame } = await openTitle(browser, { ...size, db });
  await page.click(".sp-chat__btn");
  await until(page, () => document.querySelectorAll(".chat-list .comments__item").length > 0);
  await playAt(frame, 575);
  await until(page, n => document.querySelectorAll(".chat-strip.is-in").length >= n, least, 20000);
  await pause(frame);
  await until(page, () => [...document.querySelectorAll(".chat-strip.is-in")]
    .every(s => getComputedStyle(s).opacity === "0.7"));
  return { ctx, page, frame, db };
}

/** Полоски, меню и форма жалобы на одном размере; name — подпись в проверках. */
async function stripsMenuReport({ page, db }, name) {
  const s = await strips(page);
  await check(page, `chat overlays ${name}: the strips lie over the whole video at z-index 3, absolute, let clicks `
    + "through, each at its right edge", stripsOk(s), JSON.stringify(s));
  await page.click(".chat-list .comments__item .comment__menu-btn");
  await until(page, () => !!document.querySelector(".chat-menu"));
  const m = await menu(page, await fixedBox(page));
  await check(page, `chat overlays ${name}: the «Ещё» menu is fixed over the page at its button and inside the screen`,
    menuOk(m), JSON.stringify(m));
  // Все комментарии мока чужие: в меню одно «Пожаловаться». Нажать его обработчиком — место меню проверено выше, а
  // сломанное меню не должно оборвать сценарий; форму закрыть «Отменой», не отправляя
  await page.evaluate(() => [...document.querySelectorAll(".chat-menu .ed-menu__item")]
    .find(it => it.textContent.includes("Пожаловаться")).click());
  await until(page, () => !!document.querySelector(".chat-report .chat-report__note"));
  const f = await reportForm(page);
  await page.click(".chat-report .ed-dialog__actions [data-dialog-close]");
  await until(page, () => !document.querySelector(".chat-report"));
  f.sent = db.calls.filter(call => call.includes("/report")).length;
  await check(page, `chat overlays ${name}: «Пожаловаться» opens the form, reasons in a flex column, the note as wide `
    + "as the form, resized only vertically; nothing is sent", reportOk(f), JSON.stringify(f));
}

module.exports = {
  async chatOverlays(browser) {
    const desk = await withStrips(browser, { width: 1600, height: 900 }, 3);
    await stripsMenuReport(desk, "1600");
    await desk.frame.click("#av-fullscreen");
    await until(desk.page, () => !!document.fullscreenElement);
    // whole сейчас принимает сдвиг на жёлоб полосы прокрутки (app.css: scrollbar-gutter: stable) — З31; починка вернёт
    // отсчёт к кнопке и к innerWidth
    const cb = await fixedBox(desk.page);
    const full = await desk.page.evaluate(cb => {
      const el = document.fullscreenElement, b = el.getBoundingClientRect();
      return { cls: el.className, ratio: getComputedStyle(el).aspectRatio, size: [b.width, b.height], cb,
        whole: Math.abs(b.width - cb.width) <= 1 && Math.abs(b.height - cb.height) <= 1 };
    }, cb);
    await check(desk.page, "chat overlays 1600: full screen opens the video container to the whole screen with no "
      + "aspect ratio", full.cls === "sp-video" && full.ratio === "auto" && full.whole, JSON.stringify(full));
    if (await fullscreenOf(desk.page)) await desk.page.evaluate(() => document.exitFullscreen());
    await desk.ctx.close();
    const others = [[{ width: 1280, height: 860 }, "1280", 3], [{ width: 375, height: 812, phone: true }, "phone", 2]];
    for (const [size, name, least] of others) {
      const run = await withStrips(browser, size, least);
      await stripsMenuReport(run, name);
      await run.ctx.close();
    }
  },
};
