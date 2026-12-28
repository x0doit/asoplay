/*
 * Сценарий QA «popup-edges» — всплывающие меню у правого края остаются в видимой области. Справа у страницы жёлоб
 * полосы прокрутки (app.css: scrollbar-gutter: stable), и innerWidth шире видимой области на его ширину. Каждое меню
 * открывается в худшем для него месте: меню кадра — правым кликом у правого края плеера, подсказка графа активности —
 * над самой правой клеткой профиля, «В список» — у своей кнопки, меню карточки — у самой правой карточки «Списков».
 * Утверждения верны на любой раскладке: отступ от видимого края не меньше 7 px, а меню кадра — своей ширины (как у
 * левого края плеера, где его ничто не ужимает). «В список» и меню карточки ни на одной из этих раскладок до края не
 * доходят — их проверки сторожат на будущее. Страж допущения, на котором стоит отсчёт: прямоугольник корня равен
 * области, от которой ставится fixed (у html нет полей, ширины и zoom). Размеры 1600, 1280, 1100 и телефон.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, check, settle } = require("../lib.cjs");
const { chatDb } = require("../chat-mock.cjs");
const { until, openTitle } = require("../chat-page.cjs");

// Видимая область — пробой fixed, inset 0; рядом — прямоугольник корня, которым её считает сайт
const area = page => page.evaluate(() => {
  const p = document.createElement("div");
  p.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none";
  document.body.append(p);
  const fixed = p.getBoundingClientRect().width;
  p.remove();
  return { fixed, root: document.documentElement.getBoundingClientRect().width, inner: innerWidth };
});
// Первый видимый элемент по селектору: левый и правый край, ширина; нет — null
const box = (page, sel) => page.evaluate(sel => {
  const el = [...document.querySelectorAll(sel)].find(x => !x.hidden && x.getBoundingClientRect().width > 0);
  if (!el) return null;
  const b = el.getBoundingClientRect();
  return { left: b.left, right: b.right, width: b.width };
}, sel);
// Отступы от краёв видимой области
const gaps = (b, a) => b && { left: Math.round(b.left), margin: Math.round(a.fixed - b.right),
  width: Math.round(b.width) };
const inside = g => !!g && g.left >= 7 && g.margin >= 7;

// Меню кадра правым кликом у левого или правого края контейнера плеера; прежнее меню сайт закрывает сам
const playerMenu = (page, side) => page.evaluate(side => {
  const a = document.querySelector("#artplayer"), b = a.getBoundingClientRect();
  const x = side === "left" ? b.left + 2 : b.right - 2;
  a.dispatchEvent(new MouseEvent("contextmenu", { clientX: x, clientY: b.top + 60, bubbles: true, cancelable: true }));
  const m = document.querySelector(".asoplayer-menu")?.getBoundingClientRect();
  return m ? { left: m.left, right: m.right, width: m.width } : null;
}, side);

/** Все проверки на одном размере; name — подпись. */
async function edges(browser, size, name) {
  const { ctx, page } = await openTitle(browser, { ...size, db: chatDb({ me: USER }) });
  const a = await area(page);
  await check(page, `popup edges ${name}: the root's box is the box fixed elements are placed in (no margins or width `
    + "on html)", Math.abs(a.root - a.fixed) <= 0.5, JSON.stringify(a));
  await page.click("#avListPickerBtn");
  await until(page, () => !document.querySelector("#avListPickerPop")?.hidden);
  const picker = gaps(await box(page, "#avListPickerPop"), a);
  await check(page, `popup edges ${name}: «В список» stays 7 px inside the visible box`, inside(picker),
    JSON.stringify(picker));
  await page.keyboard.press("Escape");
  const own = await playerMenu(page, "left"), atEdge = await playerMenu(page, "right");
  const menu = { ...gaps(atEdge, a), own: own && Math.round(own.width) };
  await check(page, `popup edges ${name}: the player's menu at the right edge keeps 7 px from the visible edge at its `
    + "own width", !!own && !!atEdge && menu.margin >= 7 && Math.abs(atEdge.width - own.width) <= 1,
    JSON.stringify(menu));
  await page.goto(SITE + "/my/lists", { waitUntil: "domcontentloaded" });
  await settle(page, 1500);
  const right = await page.evaluate(() => {
    const rights = [...document.querySelectorAll(".card-action-menu")].map(b => b.getBoundingClientRect().right);
    return rights.length ? rights.indexOf(Math.max(...rights)) : -1;
  });
  if (right >= 0) await (await page.$$(".card-action-menu"))[right].click();
  await page.waitForTimeout(300);
  const card = gaps(await box(page, ".card-action-pop:not([hidden])"), a);
  await check(page, `popup edges ${name}: the rightmost card's menu stays 7 px inside the visible box`, inside(card),
    JSON.stringify(card));
  await page.goto(SITE + "/@qa-viewer", { waitUntil: "domcontentloaded" });
  await settle(page, 2500);
  const cell = await page.evaluate(() => {
    const all = [...document.querySelectorAll(".gh-cell")].filter(c => c.getBoundingClientRect().width > 0);
    const c = all.sort((p, q) => q.getBoundingClientRect().right - p.getBoundingClientRect().right)[0];
    if (!c) return null;
    c.scrollIntoView({ block: "center" });
    const b = c.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  if (cell) await page.mouse.move(cell.x, cell.y);
  await until(page, () => {
    const t = document.querySelector("#avGhTip");
    return !!t && !t.hidden && !t.style.visibility;
  });
  const tip = gaps(await box(page, "#avGhTip"), a);
  await check(page, `popup edges ${name}: the activity tip over the rightmost day keeps 7 px from the visible edge`,
    !!tip && tip.margin >= 7, JSON.stringify(tip));
  await ctx.close();
}

module.exports = {
  async popupEdges(browser) {
    const sizes = [[{ width: 1600, height: 900 }, "1600"], [{ width: 1280, height: 860 }, "1280"],
      [{ width: 1100, height: 800 }, "1100"], [{ width: 375, height: 812, phone: true }, "phone"]];
    for (const [size, name] of sizes) await edges(browser, size, name);
  },
};
