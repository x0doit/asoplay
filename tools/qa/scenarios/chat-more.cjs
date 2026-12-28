/*
 * Сценарий QA «chat-more» — чат серии вне компьютера 1600 px: гость, лист на телефоне в двух темах, 1280 px (колонка
 * чата встаёт справа от плеера), пусто и «комментарии недоступны», плеер Kodik («Тетрадь смерти»): полоски, перемотка
 * по минуте через его API и его собственный «во весь экран». Кнопка «Наверх» не ложится на чат: 1100, 1280, 1440 px
 * и лист на телефоне.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { USER, check, shot, overflowing } = require("../lib.cjs");
const { chatDb } = require("../chat-mock.cjs");
const { playAt, pause, until, openTitle, frameColumns, stripTexts, videoTime } = require("../chat-page.cjs");

// Комментарии к 1-й серии «Тетради смерти» на 5–40 с
function kodikDb() {
  const db = chatDb({ me: null });
  db.roots = [6, 10, 15, 21, 28, 40].map((m, i) => ({ id: 900 + i, object: "asoplay:episode:1535.1",
    author: { id: 9200 + i, alias: `qa_k${i}`, first_name: ["Лайт", "Миса", "Эл", "Рюк", "Мелло", "Ниа"][i], last_name: "", avatar: null },
    text: `Комментарий на ${m} секунде`, date: Math.floor(Date.now() / 1000) - 600 + i, thread: null, moment: m,
    reply_to: null, replies_count: 0, likes_count: i, liked: false }));
  return db;
}

// Низ открытого чата у нижнего края окна: видна ли «Наверх» и доступна ли отправка (точка у правого края кнопки
// «Отправить» попадает в поле чата, а не в «Наверх»)
async function toTopAtChatBottom(page) {
  await page.evaluate(() => window.scrollBy(0, document.querySelector(".chat-panel").getBoundingClientRect().bottom - innerHeight));
  await page.waitForTimeout(500);
  return page.evaluate(() => {
    const send = document.querySelector('.chat-compose button[aria-label="Отправить"]').getBoundingClientRect();
    const hit = document.elementFromPoint(send.right - 4, send.top + send.height / 2);
    return { scrollY: Math.round(scrollY), shown: document.querySelector("#toTop").classList.contains("show"), send: !!hit?.closest(".chat-compose") };
  });
}

// Чат закрыт — «Наверх» как раньше: видна, если страница прокручена ниже 400 px
async function toTopAfterClose(page, close) {
  await page.click(close);
  return until(page, () => document.querySelector("#toTop").classList.contains("show") === scrollY > 400, null, 3000);
}

module.exports = {
  // Гость: читает, «Ответить» нет, вместо поля — «Войдите», у сердца — подсказка
  async chatGuest(browser) {
    const db = chatDb({ me: null });
    const { ctx, page } = await openTitle(browser, { db, signed: false });
    await page.click(".sp-chat__btn");
    await until(page, () => document.querySelectorAll(".chat-list .comments__item").length > 0);
    await page.click('.chat-list .comments__item[data-id="1"] .comment__like');
    await check(page, "chat guest: no «Ответить», a sign-in row instead of the field, the heart says «Войдите, чтобы отметить»",
      (await page.$$(".comment__reply")).length === 0 && await page.isVisible(".chat-guest")
      && await page.isVisible('.comments__item[data-id="1"] .ed-tip.is-open .ed-tip__bubble')
      && !db.calls.some(c => c.startsWith("PUT ")));
    await frameColumns(page);
    await shot(page, "chat-guest");
    await ctx.close();
  },

  // Телефон: лист под видео, видео на экране, ничего не вылезает, крестик закрывает; тёмная тема
  async chatPhone(browser) {
    const db = chatDb({ me: USER });
    const { ctx, page, frame } = await openTitle(browser, { width: 375, height: 812, phone: true, db });
    await page.click(".sp-chat__btn");
    await until(page, () => document.querySelectorAll(".chat-list .comments__item").length > 0);
    await playAt(frame, 575);
    await until(page, () => document.querySelectorAll(".chat-strip.is-in").length >= 2, null, 20000);
    await pause(frame);
    const sheet = await page.evaluate(() => {
      const panel = document.querySelector(".chat-panel"), video = document.querySelector(".sp-video");
      return { sheet: panel.classList.contains("is-sheet"), top: Math.round(panel.getBoundingClientRect().top),
        videoBottom: Math.round(video.getBoundingClientRect().bottom), locked: document.documentElement.classList.contains("chat-sheet-open"),
        strips: document.querySelectorAll(".chat-strip.is-in").length, spoilers: document.querySelectorAll(".comment__text.is-spoiler").length };
    });
    const over = await overflowing(page);
    await check(page, "chat phone: a sheet right under the video, page locked, at most 2 strips, spoilers blurred, nothing sticks out",
      sheet.sheet && Math.abs(sheet.top - sheet.videoBottom) <= 2 && sheet.locked && sheet.strips <= 2 && sheet.spoilers > 0
      && over.scrollWidth <= over.vw, JSON.stringify({ ...sheet, over: over.items }));
    await shot(page, "chat-phone");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(400);
    await shot(page, "chat-phone-dark");
    await page.click(".chat-close");
    await check(page, "chat phone: × closes the sheet and unlocks the page",
      !(await page.isVisible(".chat-panel")) && !(await page.evaluate(() => document.documentElement.classList.contains("chat-sheet-open"))));
    await ctx.close();
  },

  // 1280 px: колонка чата встаёт справа от плеера, со спойлерами
  async chatWide(browser) {
    const db = chatDb({ me: USER });
    const { ctx, page, frame } = await openTitle(browser, { width: 1280, height: 860, db });
    await page.click(".sp-chat__btn");
    await until(page, () => document.querySelectorAll(".chat-list .comments__item").length > 0);
    await playAt(frame, 575);
    await until(page, () => document.querySelectorAll(".chat-strip.is-in").length >= 3, null, 20000);
    await pause(frame);
    const side = await page.evaluate(() => {
      const card = document.querySelector("#avPlayerCard").getBoundingClientRect(), panel = document.querySelector(".chat-panel").getBoundingClientRect();
      return { right: panel.left >= card.right, bottom: Math.round(panel.bottom - card.bottom) };
    });
    await check(page, "chat 1280: the chat stands to the right of the player, even with the card",
      side.right && Math.abs(side.bottom) <= 2 && (await page.$$(".comment__text.is-spoiler")).length > 0, JSON.stringify(side));
    await frameColumns(page);
    await page.waitForTimeout(600);
    await shot(page, "chat-1280");
    // «Наверх» не ложится на отправку: низ чата у нижнего края окна — кнопки не видно; чат закрыт — она вернулась
    const totop = await toTopAtChatBottom(page);
    await shot(page, "chat-1280-bottom");
    const back = await toTopAfterClose(page, ".sp-chat__btn");
    await check(page, "chat 1280: «Наверх» hides while it would cover the chat (the send button stays reachable) and comes back when the chat closes",
      totop.scrollY > 400 && !totop.shown && totop.send && back, JSON.stringify({ ...totop, back }));
    await ctx.close();
  },

  // «Наверх» и чат на 1100 (колонка встаёт только с чатом) и 1440 px (колонка справа), как на 1280 в chatWide; на
  // телефоне — пока открыт лист, кнопка спрятана и не ложится на поле, × — как раньше
  async chatToTop(browser) {
    // Окна — как у замера на проде, где нашёлся баг: страница прокручивается ниже 400 px, и «Наверх» уже видна
    for (const [width, height] of [[1100, 800], [1440, 900]]) {
      const { ctx, page } = await openTitle(browser, { width, height, db: chatDb({ me: USER }) });
      await page.click(".sp-chat__btn");
      await until(page, () => document.querySelectorAll(".chat-list .comments__item").length > 0);
      const totop = await toTopAtChatBottom(page);
      const back = await toTopAfterClose(page, ".sp-chat__btn");
      await check(page, `chat ${width}: «Наверх» hides while it would cover the chat (the send button stays reachable) and comes back when the chat closes`,
        totop.scrollY > 400 && !totop.shown && totop.send && back, JSON.stringify({ ...totop, back }));
      await ctx.close();
    }
    // Колонка чата выросла без прокрутки (карточка плеера стала выше — _fitHeight по ResizeObserver): кнопка,
    // стоявшая ниже чата, прячется и так
    const grow = await openTitle(browser, { width: 1280, height: 860, db: chatDb({ me: USER }) });
    await grow.page.click(".sp-chat__btn");
    await until(grow.page, () => document.querySelectorAll(".chat-list .comments__item").length > 0);
    await grow.page.evaluate(() => window.scrollBy(0, document.querySelector(".chat-panel").getBoundingClientRect().bottom - innerHeight + 250));
    await grow.page.waitForTimeout(500);
    const before = await grow.page.evaluate(() => document.querySelector("#toTop").classList.contains("show"));
    await grow.page.evaluate(() => { document.querySelector("#avPlayerCard").style.paddingBottom = "300px"; });
    const hidden = await until(grow.page, () => !document.querySelector("#toTop").classList.contains("show"), null, 3000);
    await check(grow.page, "chat 1280: the chat column grows without a scroll — «Наверх» hides as soon as it would cover the chat",
      before && hidden, JSON.stringify({ before, hidden }));
    await grow.ctx.close();
    const { ctx, page } = await openTitle(browser, { width: 375, height: 812, phone: true, db: chatDb({ me: USER }) });
    await page.click(".sp-chat__btn");
    await until(page, () => document.querySelectorAll(".chat-list .comments__item").length > 0);
    await page.waitForTimeout(500);
    const sheet = await page.evaluate(() => {
      const send = document.querySelector('.chat-compose button[aria-label="Отправить"]').getBoundingClientRect();
      const hit = document.elementFromPoint(send.right - 4, send.top + send.height / 2);
      return { sheet: document.querySelector(".chat-panel").classList.contains("is-sheet"), scrollY: Math.round(scrollY),
        shown: document.querySelector("#toTop").classList.contains("show"), send: !!hit?.closest(".chat-compose") };
    });
    const back = await toTopAfterClose(page, ".chat-close");
    await check(page, "chat phone: while the sheet is open «Наверх» is hidden and the field is reachable; after × the button is as before",
      sheet.sheet && !sheet.shown && sheet.send && back, JSON.stringify({ ...sheet, back }));
    await ctx.close();
  },

  // Пусто и «комментарии недоступны» (ошибка с «Повторить»)
  async chatStates(browser) {
    const db = chatDb({ me: USER, empty: true });
    const { ctx, page } = await openTitle(browser, { width: 1600, height: 900, db });
    await page.click(".sp-chat__btn");
    await until(page, () => !!document.querySelector(".chat-list .ed-empty, .chat-list .comments__item"));
    await check(page, "chat: an empty episode says how to start", (await page.textContent(".chat-list .ed-empty__title")) === "Комментариев пока нет");
    await page.locator(".chat-panel").screenshot({ path: await shot(page, "chat-empty") });
    await page.click(".sp-chat__btn");
    db.fail = true;
    await page.click(".sp-chat__btn");
    await until(page, () => !!document.querySelector('.chat-list [data-act="retry"]'));
    await check(page, "chat: comments unavailable — an error with «Повторить»", (await page.textContent(".chat-list .ed-empty__title")) === "Чат не загрузился");
    await page.locator(".chat-panel").screenshot({ path: await shot(page, "chat-unavailable") });
    db.fail = false;
    await page.click('.chat-list [data-act="retry"]');
    await check(page, "chat: «Повторить» loads again", await until(page, () => !!document.querySelector(".chat-list .ed-empty, .chat-list .comments__item")));
    await ctx.close();
  },

  // Соцсеть отказывает: окно вперёд просится снова только после паузы (5 с, потом 10 с), а с Retry-After — после него,
  // а не на каждом сообщении плеера о времени (до 4 в секунду на зрителя). Две страницы: без Retry-After и с ним
  async chatBackoff(browser) {
    const refusals = async (retryAfter, seconds) => {
      const db = chatDb({ me: USER });
      const { ctx, page, frame } = await openTitle(browser, { width: 1600, height: 900, db });
      await page.click(".sp-chat__btn");
      await until(page, () => document.querySelectorAll(".chat-list .comments__item").length > 0);
      const asks = () => db.calls.filter(c => c.startsWith("GET /comments?") && c.includes("sort=moment") && c.includes("from="));
      Object.assign(db, { fail: true, retryAfter });
      // Чат мог сам дозапросить следующее окно до отказа (край списка виден, конец серии известен) — гонка с этой
      // проверкой. Поэтому перемотка не на минуту наугад, а за край уже полученных окон: следующее окно обязано
      // попроситься и получить отказ при любом исходе гонки
      const before = asks();
      const edge = Math.max(0, ...before.map(c => Number(new URLSearchParams(c.split("?")[1]).get("to")) || 0));
      const videoAtFail = Math.round(await videoTime(frame));
      await playAt(frame, edge + 30);
      await page.waitForTimeout(seconds * 1000);
      const asked = asks().length - before.length;
      await ctx.close();
      return { asked, edge, videoAtFail };
    };
    const plain = await refusals(0, 12);
    const told = await refusals(30, 12);
    await check(null, "chat: a refused window is asked again only after a pause (5 s, then 10 s), and only after Retry-After when the server sets it",
      plain.asked === 2 && told.asked === 1, JSON.stringify({ plain, told }));
  },

  // Kodik: время приходит из его событий, полоски поверх его кадра, «▶ m:ss» перематывает через его API
  async chatKodik(browser) {
    const db = kodikDb();
    const { ctx, page } = await openTitle(browser, { width: 1600, height: 900, db, signed: false, path: "/anime/1535" });
    const kodik = page.frames().find(f => /\/(serial|season|video|seria|uv)\//.test(new URL(f.url()).pathname));
    await page.click(".sp-chat__btn");
    await until(page, () => document.querySelectorAll(".chat-list .comments__item").length > 0);
    await kodik?.locator("a.play_button").click({ timeout: 8000 }).catch(() => {});
    const flew = await until(page, () => document.querySelectorAll(".chat-strip.is-in").length >= 1, null, 30000);
    const strips = await stripTexts(page);
    const seekable = await page.$$eval(".comment__moment", b => b.length > 0 && b.every(x => !x.disabled));
    await check(page, "chat Kodik: strips fly over Kodik at their minutes, minutes are seek buttons",
      flew && strips.every(t => t.startsWith("Комментарий на")) && seekable, JSON.stringify({ strips, seekable }));
    await frameColumns(page);
    await shot(page, "chat-kodik");
    await page.locator('.comments__item[data-id="905"] .comment__moment').click().catch(() => {});
    const jumped = await until(page, () => /^Сейчас 00:4\d$/.test(document.querySelector(".chat-now")?.textContent.trim() || ""), null, 12000);
    await check(page, "chat Kodik: «▶ 00:40» seeks Kodik through its API", jumped, (await page.textContent(".chat-now").catch(() => "")).trim());
    const box = await page.locator(".player-frame").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const target = await kodik?.evaluate(() => {
      const e = document.querySelector(".fp-x-fullscreen");
      const r = e?.getBoundingClientRect();
      return r && r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
    }).catch(() => null);
    if (target) await page.mouse.click(box.x + target.x, box.y + target.y);
    await page.waitForTimeout(1500);
    const full = await page.evaluate(() => document.fullscreenElement?.className || null);
    await check(page, "chat Kodik: its own «во весь экран» works (the strips stay on the page, not in Kodik's full screen)",
      full === "player-frame", String(full));
    if (full) await page.evaluate(() => document.exitFullscreen());
    await ctx.close();
  },
};
