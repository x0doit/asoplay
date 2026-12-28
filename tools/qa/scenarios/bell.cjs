/*
 * Сценарий QA «bell» — колокольчик Anime Social в шапке (АП-Л4, js/account/social-bell.js): слева от аватара; числа
 * приходят кадром «counters» по /ws и меняются без перезагрузки; на кнопке — сумма, 0 — без числа, больше 99 — «99+»;
 * меню — три пункта со своими значками и числами, ссылки — целиком, с адресом соцсети из /auth/config, в новую вкладку;
 * Esc закрывает и возвращает фокус; открыто одно меню из двух — в обе стороны; подпись для диктора согласована с числом
 * («1 новое», «8 новых»); новая отрисовка шапки (кадр me) числа сохраняет, выход — сбрасывает: после нового входа
 * числа нет до первого кадра; кадр без чисел (отказали все сессии) — тоже как до первого. ПК и телефон (меню во всю
 * ширину) — снимки для владельца.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, accountMocks, check, liveSocket, settle, shot } = require("../lib.cjs");
const { routeFetch } = require("../local-names.cjs");

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: "ru-RU" };
const DESKTOP = { viewport: { width: 1360, height: 860 }, locale: "ru-RU" };
const SOCIAL = "https://social.test";  // адрес соцсети из /auth/config — ссылки меню строятся от него

async function run(browser, phone) {
  const tag = phone ? "phone" : "desktop";
  const ctx = await browser.newContext(phone ? PHONE : DESKTOP);
  const page = await ctx.newPage();
  await accountMocks({ calls: [] })(page);
  await page.route("**/auth/config", async route => {  // вход через соцсеть включён и её адрес известен, как friends.cjs
    const resp = await routeFetch(route);
    const body = await resp.json();
    await route.fulfill({ response: resp, json: { ...body, as_login: true, social: { ...body.social, site_url: SOCIAL } } });
  });
  const live = await liveSocket(page, USER.id);
  await page.goto(SITE + "/", { waitUntil: "domcontentloaded" }); await settle(page, 1500);
  const send = async (frame) => { live.sockets.forEach(ws => ws.send(JSON.stringify(frame))); await page.waitForTimeout(250); };
  const state = () => page.evaluate(() => {
    const btn = document.querySelector("#avBellBtn"), count = btn?.querySelector(".app-bell__count");
    const values = [...document.querySelectorAll("#avBellDrop [data-bell]")].map(el => el.hidden ? "" : el.textContent);
    return { badge: count && !count.hidden ? count.textContent : "", label: btn?.getAttribute("aria-label"), values,
      open: document.querySelector("#avBellDrop")?.classList.contains("is-open"), expanded: btn?.getAttribute("aria-expanded") };
  });
  const opened = () => page.evaluate(() => ["#avBellDrop", "#avAccountDrop"].map(s => !!document.querySelector(s)?.classList.contains("is-open")));
  const box = (sel) => page.$eval(sel, el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; });

  const bell = await box("#avBellBtn"), avatar = await box("#avAccountBtn");
  await check(page, `bell ${tag}: left of the avatar`, bell.right <= avatar.left + 1, `${Math.round(bell.right)} ≤ ${Math.round(avatar.left)}`);
  await check(page, `bell ${tag}: no number before the first frame`, (await state()).badge === "");
  await send({ type: "counters", messages: 2, notifications: 5, friend_requests: 1 });
  let s = await state();
  await check(page, `bell ${tag}: the sum shows at once`, s.badge === "8" && s.label === "Anime Social: 8 новых", `${s.badge} | ${s.label}`);
  await shot(page, `bell-${tag}-8`);

  await page.click("#avBellBtn"); await page.waitForTimeout(300);
  s = await state();
  await check(page, `bell ${tag}: the menu opens with each number`, s.open && s.expanded === "true" && s.values.join(",") === "2,5,1", s.values.join(","));
  const links = await page.$$eval("#avBellDrop a.ed-menu__item", els => els.map(a => [a.textContent.trim(), a.getAttribute("href"),
    a.target, a.rel, a.querySelector("i").className]));
  await check(page, `bell ${tag}: the items lead to the social network's own address in a new tab`,
    links.map(l => l[1]).join(" ") === `${SOCIAL}/dialogs ${SOCIAL}/notification ${SOCIAL}/friends/requests`
      && links.every(l => l[2] === "_blank" && l[3] === "noopener"), links.map(l => l[1]).join(" "));
  await check(page, `bell ${tag}: icons as in the mockup`, links.map(l => l[4].split(" ").pop()).join(",") === "fa-comment,fa-bell,fa-user-plus");
  if (phone) {
    const drop = await box("#avBellDrop");
    await check(page, "bell phone: the menu spans the screen", drop.width >= 390 - 2 * 16, `${Math.round(drop.width)} px`);
  }
  await shot(page, `bell-${tag}-menu`);
  await page.keyboard.press("Escape"); await page.waitForTimeout(200);
  s = await state();
  const focused = await page.evaluate(() => document.activeElement?.id);
  await check(page, `bell ${tag}: Esc closes and returns focus`, !s.open && s.expanded === "false" && focused === "avBellBtn", focused);

  await page.click("#avBellBtn"); await page.waitForTimeout(200);
  await page.click("#avAccountBtn"); await page.waitForTimeout(300);
  const toAccount = await opened();
  await page.click("#avBellBtn"); await page.waitForTimeout(300);
  const toBell = await opened();
  await check(page, `bell ${tag}: one menu at a time, both ways`, JSON.stringify([toAccount, toBell]) === "[[false,true],[true,false]]",
    JSON.stringify([toAccount, toBell]));
  await page.keyboard.press("Escape");

  await send({ type: "counters", messages: 0, notifications: 0, friend_requests: 0 });
  s = await state();
  await check(page, `bell ${tag}: zero shows no number anywhere`, s.badge === "" && s.values.join("") === "" && s.label === "Anime Social: 0 новых");
  await send({ type: "counters", messages: 120, notifications: 25, friend_requests: 5 });
  s = await state();
  await check(page, `bell ${tag}: over 99 reads 99+`, s.badge === "99+" && s.values.join(",") === "99+,25,5", `${s.badge} | ${s.values}`);
  await shot(page, `bell-${tag}-99`);
  await send({ type: "counters", messages: 1, notifications: 20, friend_requests: 0 });
  const label21 = (await state()).label;
  await send({ type: "counters", messages: 0, notifications: 1, friend_requests: 0 });
  s = await state();
  await check(page, `bell ${tag}: the label agrees with the number`,
    label21 === "Anime Social: 21 новое" && s.label === "Anime Social: 1 новое" && s.badge === "1", `${label21} | ${s.label}`);

  await send({ type: "me", user: { ...USER, name: "Новое имя из соцсети" } });  // шапка рисуется заново
  const redrawn = await page.evaluate(() => document.querySelector("#avAccountBtn .app-user__name")?.textContent);
  s = await state();
  await check(page, `bell ${tag}: a redrawn header keeps the numbers`, redrawn === "Новое имя из соцсети" && s.badge === "1", `${redrawn} | ${s.badge}`);

  await page.click("#avAccountBtn"); await page.waitForTimeout(200);
  await page.click("#avAccountDrop [data-logout]"); await page.waitForTimeout(500);
  const guest = await page.evaluate(() => !document.querySelector("#avSocialBell") && !document.querySelector("#avAccountBtn"));
  await page.evaluate(async () => {  // снова вошёл, без перезагрузки: тот же модуль account.js, что у страницы
    const url = performance.getEntriesByType("resource").map(e => e.name).find(n => n.includes("/js/account.js"));
    await (await import(url)).refresh();
  });
  await page.waitForTimeout(500);
  s = await state();
  await check(page, `bell ${tag}: logging out forgets the numbers`, guest && s.label === "Anime Social: 0 новых" && s.badge === "",
    `guest ${guest} | ${s.badge} | ${s.label}`);

  await send({ type: "counters", messages: 3, notifications: 0, friend_requests: 0 });
  const back = (await state()).badge;
  await send({ type: "counters" });  // все сессии человека получили отказ: чисел нет — как до первого кадра
  s = await state();
  await check(page, `bell ${tag}: a frame without numbers clears them`,
    back === "3" && s.badge === "" && s.values.join("") === "" && s.label === "Anime Social: 0 новых", `${back} | ${s.badge} | ${s.label}`);
  await ctx.close();
}

module.exports = {
  async bell(browser) { await run(browser, false); },
  async bellPhone(browser) { await run(browser, true); },
};
