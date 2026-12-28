/*
 * Сценарий QA «chat-overlays» — то, что задаёт css/chat/04-chat-overlays.css, по вычисленным стилям: полоски поверх
 * видео, открытое меню «Ещё» у комментария, форма жалобы из него и во весь экран. Компьютер 1600 px, колонка 1280 px
 * и лист на телефоне; во весь экран — на 1600, как в chat.cjs, а то, что после выхода из него страница и список чата
 * стоят, где стояли перед входом, — на 1600 и 1280 (на телефоне headless ведёт себя во весь экран иначе): страница
 * заранее встаёт так, что кнопка кадра видна, иначе Playwright докрутит её сам. Утверждения от раскладки не зависят:
 * ширину полосок (75 % и 85 % на телефоне) не сверяют. Во весь экран раскрывается карточка плеера (видео и колонка
 * чата, css/chat/05-chat-fullscreen.css); Chrome сам растягивает элемент во весь экран своими стилями, поэтому размер
 * проверяется по всему окну, innerWidth × innerHeight (жёлоб полосы прокрутки во весь экран снимает
 * css/base/01-layout.css). Жалобу только открывают и закрывают: запроса /report в мок не уходит.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { USER, check } = require("../lib.cjs");
const { chatDb } = require("../chat-mock.cjs");
const { playAt, pause, until, openTitle } = require("../chat-page.cjs");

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

// Видимая область для fixed: справа у страницы жёлоб полосы прокрутки (app.css: scrollbar-gutter: stable), и она уже
// innerWidth (на 1600 — 1585 px), а clientWidth этого не показывает. Меряется пробой fixed, inset 0
const fixedBox = page => page.evaluate(() => {
  const p = document.createElement("div");
  p.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none";
  document.body.append(p);
  const b = p.getBoundingClientRect();
  p.remove();
  return { width: b.width, height: b.height };
});

// Открытое меню «Ещё»: fixed, 1100, не уже 200 px, поверх страницы, у своей кнопки и внутри видимой области. Место —
// как его ставит actions.js: top — под кнопкой, правый край — у правого края кнопки
const menu = (page, cb) => page.evaluate(cb => {
  const m = document.querySelector(".chat-menu"), c = getComputedStyle(m), b = m.getBoundingClientRect();
  const btn = document.querySelector('.comment__menu-btn[aria-expanded="true"]').getBoundingClientRect();
  const center = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
  const want = [Math.min(btn.bottom + 4, innerHeight - 120), btn.right];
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

// Два кадра отрисовки: всё, что страница сделала по событию, уже на экране
const frames = page => page.evaluate(() => new Promise(done => {
  requestAnimationFrame(() => requestAnimationFrame(done));
}));

// Перед входом во весь экран страница встаёт так, чтобы кнопка кадра «во весь экран» была видна у нижнего края: тогда
// Playwright при клике сам ничего не докручивает, а колонка чата ещё не прилипла и двигается вместе со страницей.
// Точка отсчёта — scrollY и верх списка чата перед кликом; события fullscreenchange — в журнал (вошли ли)
async function beforeFullscreen({ page, frame }) {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const inFrame = await frame.$eval(".ap-fullscreen", b => b.getBoundingClientRect().bottom);
  await page.evaluate(inFrame => {
    const f = document.querySelector(".player-frame").getBoundingClientRect();
    window.scrollTo({ top: Math.max(0, f.top + inFrame - innerHeight + 24), behavior: "instant" });
  }, inFrame);
  await frames(page);
  return page.evaluate(() => {
    window.__chatFs = [];
    document.addEventListener("fullscreenchange", () => window.__chatFs.push(!!document.fullscreenElement));
    return { y: scrollY, list: document.querySelector(".chat-list").getBoundingClientRect().top };
  });
}

// Вход — клик по кнопке кадра и само событие входа: выйти раньше, чем страница его получит, — значит, оба события
// придут уже после выхода
async function enterFullscreen({ page, frame }) {
  await frame.click(".ap-fullscreen");
  await until(page, () => window.__chatFs.includes(true));
}

/** Выход, событие выхода и два кадра: страница и список чата стоят, где стояли перед входом, ±1 px. */
async function stays(page, name, at) {
  await page.evaluate(() => document.exitFullscreen());
  await until(page, () => window.__chatFs.includes(false));
  await frames(page);
  const s = await page.evaluate(() => ({ events: window.__chatFs, y: scrollY,
    list: document.querySelector(".chat-list").getBoundingClientRect().top }));
  await check(page, `chat overlays ${name}: after leaving full screen the page and the chat list are where they were `
    + "before", Math.abs(s.y - at.y) <= 1 && Math.abs(s.list - at.list) <= 1, JSON.stringify({ at, ...s }));
}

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
    const at = await beforeFullscreen(desk);
    await enterFullscreen(desk);
    const full = await desk.page.evaluate(() => {
      const el = document.fullscreenElement, b = el.getBoundingClientRect();
      return { id: el.id, ratio: getComputedStyle(el).aspectRatio, size: [b.width, b.height],
        screen: [innerWidth, innerHeight],
        whole: Math.abs(b.width - innerWidth) <= 1 && Math.abs(b.height - innerHeight) <= 1 };
    });
    await check(desk.page, "chat overlays 1600: full screen opens the player card to the whole screen with no "
      + "aspect ratio", full.id === "avPlayerCard" && full.ratio === "auto" && full.whole, JSON.stringify(full));
    await stays(desk.page, "1600", at);
    await desk.ctx.close();
    const others = [[{ width: 1280, height: 860 }, "1280", 3], [{ width: 375, height: 812, phone: true }, "phone", 2]];
    for (const [size, name, least] of others) {
      const run = await withStrips(browser, size, least);
      await stripsMenuReport(run, name);
      if (name === "1280") {
        const at = await beforeFullscreen(run);
        await enterFullscreen(run);
        await stays(run.page, name, at);
      }
      await run.ctx.close();
    }
  },
};
