/*
 * Сценарий QA «account-deleted» — человек сам удалил аккаунт (В24, СС-44.6): пометка «Профиль удалён» у друга и в
 * заявке, кадр friend_deleted (список, блок тайтла, открытый профиль), заглушка профиля, конец сессии (4001 — страница
 * как у гостя, без прежних «Смотрю» и «В избранном»; с причиной account_deleted — ещё окно «Аккаунт удалён»; гостевой
 * hello после пропущенного 4001; свой выход — без мелькания /login) — компьютер и телефон. Вход удалённого —
 * account-deleted-login.cjs. Ответы AsoPlay и соцсети подменены: без входа и без базы.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, USER, accountMocks, check, liveSocket, overflowing, settle, shot, watchConsole } = require("../lib.cjs");
const { routeFetch } = require("../local-names.cjs");

const F = (id, name, extra = {}) => ({ id, name, avatar: null, sex: 1, profile_path: `/@friend${id}`,
  social_url: `https://social.test/profile${id}`, verified: false, elite: false, on_asoplay: false, watching: null,
  social: null, last_seen: null, deleted: false, ...extra });
const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const YUKI = { id: 6, handle: "yuki-sato", profile_path: "/@yuki-sato", name: "Юки Сато", avatar: null, avatar_small: null };
const GONE = { user: YUKI, deleted: true };
// Открытый профиль до удаления (списки и активность скрыты — страница не просит их отдельно)
const OPEN = { user: YUKI, is_owner: false, privacy: { hide_lists: true, hide_activity: true }, counts: null, activity: null };

async function friendsPage(browser, vp, tag) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.phone, hasTouch: vp.phone,
    deviceScaleFactor: vp.phone ? 2 : 1, colorScheme: vp.phone ? "dark" : "light", locale: "ru-RU" });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
  watchConsole(page, errors, `account-deleted ${tag}`);
  const state = { calls: [], signedOut: false, friendsCalls: 0, profileCalls: [], profileGone: true,
    pending: { incoming: [], outgoing: [] } };
  await accountMocks(state)(page);
  await page.route("**/auth/config", async route => {
    const resp = await routeFetch(route);
    await route.fulfill({ response: resp, json: { ...(await resp.json()), as_login: true, as_api_url: "https://social.test/api/v2" } });
  });
  // После 4001 вход закрыт: /auth/me — гость (маршрут позже accountMocks — срабатывает первым)
  await page.route(/\/auth\/me(\?|$)/, route => (state.unsure ? json(route, { authenticated: false, user: null, unavailable: true })
    : state.signedOut ? json(route, { authenticated: false, user: null }) : route.fallback()));
  await page.route(/\/account\/friends(\?|$)/, route => { state.friendsCalls += 1; return json(route, state.friends); });
  await page.route(/\/account\/friends\/title\/\d+/, route => json(route, state.title));
  await page.route(/\/account\/friends\/requests\?type=(incoming|outgoing)/, route => {
    const kind = new URL(route.request().url()).searchParams.get("type");
    return json(route, { items: state.pending[kind], next_cursor: null, total: state.pending[kind].length });
  });
  await page.route(/\/account\/friends\/suggestions$/, route => json(route, { items: [] }));
  await page.route(/\/profile\/yuki-sato\//, route => {
    state.profileCalls.push(new URL(route.request().url()).pathname);
    return json(route, state.profileGone ? GONE : OPEN);
  });
  const live = await liveSocket(page, USER.id);
  const frame = async (data) => { for (const ws of live.sockets) ws.send(JSON.stringify(data)); await page.waitForTimeout(250); };
  const row = (id) => page.$eval(`.friends__item[data-user-id="${id}"]`, el => ({
    meta: el.querySelector(".ed-user__meta")?.textContent.trim(), mark: !!el.querySelector(".deleted-mark .fa-user-slash"),
    dot: !!el.querySelector(".ed-ava__dot"), write: !!el.querySelector("[data-friend-write]"),
    menu: !!el.querySelector("[data-friend-menu]"), accept: !!el.querySelector("[data-friend-accept]"),
    decline: !!el.querySelector("[data-friend-decline]") })).catch(() => null);
  return { ctx, page, errors, state, live, frame, row };
}

module.exports = {
  async accountDeleted(browser) {
    for (const vp of [{ width: 1280, height: 860, phone: false }, { width: 390, height: 844, phone: true }]) {
      const tag = vp.phone ? "phone" : "desktop";
      const { ctx, page, errors, state, live, frame, row } = await friendsPage(browser, vp, tag);
      const sec = Math.floor(Date.now() / 1000);

      // Друг, удаливший аккаунт: пометка вместо «в сети», без точки и «Написать», «⋯» на месте
      state.friends = { connected: true, total: 3, online: 1, requests: { incoming: 2, outgoing: 0 }, items: [
        F(1, "Сакура Харуно", { on_asoplay: true }), F(4, "Какаши Хатаке", { last_seen: sec - 300 }), F(6, "Юки Сато", { deleted: true })] };
      await page.goto(SITE + "/my/friends", { waitUntil: "domcontentloaded" }); await settle(page, 1200);
      const yuki = await row(6), sakura = await row(1);
      await check(page, `account-deleted ${tag}: a deleted friend — «Профиль удалён», no dot, no «Написать», the menu stays`,
        yuki?.meta === "Профиль удалён" && yuki.mark && !yuki.dot && !yuki.write && yuki.menu, JSON.stringify(yuki));
      await check(page, `account-deleted ${tag}: other friends are as before`,
        sakura?.meta === "онлайн на AsoPlay" && sakura.dot && sakura.write, JSON.stringify(sakura));
      await frame({ type: "presence", user: { id: 6, name: "Юки Сато", avatar: null, profile_path: "/@yuki-sato" }, on_asoplay: true, watching: null });
      await frame({ type: "social_presence", user_id: 6, online_where: "site", last_seen: null });
      const still = await row(6);
      await check(page, `account-deleted ${tag}: presence frames do not bring the deleted friend back online`,
        still?.meta === "Профиль удалён" && !still.dot, JSON.stringify(still));
      const o1 = await overflowing(page);
      await check(page, `account-deleted ${tag}: friends — nothing sticks out`, !o1.items.length && o1.scrollWidth <= vp.width, JSON.stringify(o1.items));
      await page.$eval('.friends__item[data-user-id="6"]', el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(150);
      await shot(page, `account-deleted-${tag}-friend`);

      // Заявка от удалённого: пометка и только «Отклонить»
      state.pending.incoming = [F(40, "Ли Рок", { deleted: true }), F(41, "Тентен")];
      await page.click('[data-filter="incoming"]'); await page.waitForTimeout(400);
      const lee = await row(40), tenten = await row(41);
      await check(page, `account-deleted ${tag}: a request from a deleted account — the mark and only «Отклонить»`,
        lee?.meta === "Профиль удалён" && lee.mark && !lee.accept && lee.decline, JSON.stringify(lee));
      await check(page, `account-deleted ${tag}: other requests keep «Принять»`, tenten?.accept && tenten.decline, JSON.stringify(tenten));
      await shot(page, `account-deleted-${tag}-request`);

      // Кадр friend_deleted: друг удалил аккаунт, пока страница открыта, — список перечитывается, строка с пометкой
      await page.goto(SITE + "/my/friends", { waitUntil: "domcontentloaded" }); await settle(page, 1200);
      const before = state.friendsCalls;
      state.friends = { ...state.friends, items: state.friends.items.map(f => (f.id === 4 ? { ...f, deleted: true, last_seen: null } : f)) };
      await frame({ type: "friend_deleted", user_id: 4 }); await settle(page, 600);
      const kakashi = await row(4);
      await check(page, `account-deleted ${tag}: friend_deleted re-reads the list and marks the friend at once`,
        state.friendsCalls > before && kakashi?.meta === "Профиль удалён" && !kakashi.write, JSON.stringify({ calls: state.friendsCalls - before, kakashi }));

      // Блок «Друзья» на странице тайтла: удаливший аккаунт уходит из него сразу
      state.title = { connected: true, total: 2, items: [{ ...F(1, "Сакура Харуно"), now: true, status: null },
        { ...F(5, "Ино Яманака"), now: false, status: "completed" }] };
      await page.goto(SITE + "/anime/52991", { waitUntil: "domcontentloaded" }); await settle(page, 4000);
      const names = () => page.$$eval("#avTitleFriends .title-friend__name", els => els.map(el => el.textContent.trim()));
      const shown = await names();
      await frame({ type: "friend_deleted", user_id: 5 });
      const left = await names();
      await check(page, `account-deleted ${tag}: the title block drops a friend who deleted the account`,
        shown.join("|") === "Сакура Харуно|Ино Яманака" && left.join("|") === "Сакура Харуно", `${shown.join("|")} → ${left.join("|")}`);

      // Открытый профиль друга, удалившего аккаунт на глазах: кадр friend_deleted — сразу заглушка
      state.profileGone = false;
      await page.goto(SITE + "/@yuki-sato", { waitUntil: "domcontentloaded" }); await settle(page, 1500);
      const opened = !!(await page.$(".profile-hero"));
      state.profileGone = true;
      await frame({ type: "friend_deleted", user_id: 6 }); await settle(page, 800);
      await check(page, `account-deleted ${tag}: an open profile turns into the stub on friend_deleted`,
        opened && !(await page.$(".profile-hero")) && !!(await page.$(".deleted-profile")), `opened ${opened}`);

      // Профиль удалённого: имя, буква вместо фото, «Профиль удалён пользователем»; списков и активности не спрашивает
      state.profileCalls = [];
      await page.goto(SITE + "/@yuki-sato", { waitUntil: "domcontentloaded" }); await settle(page, 1500);
      const stub = await page.evaluate(() => ({
        name: document.querySelector(".deleted-profile__name")?.textContent.trim(),
        note: document.querySelector(".deleted-profile__note")?.textContent.trim(),
        letter: document.querySelector(".deleted-profile__ava .ed-ava__initials")?.textContent.trim(),
        hero: !!document.querySelector(".profile-hero"), home: document.querySelector(".deleted-profile .ed-btn")?.getAttribute("href") }));
      await check(page, `account-deleted ${tag}: a deleted profile shows the name and «Профиль удалён пользователем» only`,
        stub.name === "Юки Сато" && stub.note === "Профиль удалён пользователем" && stub.letter === "Ю" && !stub.hero && stub.home === "/",
        JSON.stringify(stub));
      await check(page, `account-deleted ${tag}: no lists or activity are asked for`,
        state.profileCalls.every(p => p.endsWith("/summary")), state.profileCalls.join(", "));
      await shot(page, `account-deleted-${tag}-profile`);

      // Конец сессии без причины (выход в другой вкладке, бан): страница заново — как у гостя, окна нет
      await page.goto(SITE + "/my/friends", { waitUntil: "domcontentloaded" }); await settle(page, 1200);
      state.signedOut = true;
      for (const ws of live.sockets) await ws.close({ code: 4001 });
      await settle(page, 1500);
      const guest = await page.evaluate(() => ({ rows: document.querySelectorAll(".friends__item").length,
        login: [...document.querySelectorAll("header a, header button")].some(el => /Войти/.test(el.textContent)),
        dialog: !!document.querySelector(".gone-overlay") }));
      await check(page, `account-deleted ${tag}: a plain 4001 redraws the page as a guest, without the window`,
        guest.rows === 0 && guest.login && !guest.dialog, JSON.stringify(guest));

      // Страница тайтла после конца сессии: «Смотрю» и «В избранном» прежнего входа не остаются (на общем компьютере)
      state.signedOut = false;
      await page.goto(SITE + "/anime/16498", { waitUntil: "domcontentloaded" }); await settle(page, 4000);
      const mine = () => page.evaluate(() => ({ list: document.querySelector("#avListPicker .list-picker-label")?.textContent.trim(),
        fav: document.querySelector("#avFavBtn .fav-label")?.textContent.trim() }));
      const was = await mine();
      state.signedOut = true;
      for (const ws of live.sockets) await ws.close({ code: 4001 });
      await settle(page, 2500);
      const now = await mine();
      await check(page, `account-deleted ${tag}: the title page drops the old «Смотрю» and «В избранном»`,
        was.list === "Смотрю" && was.fav === "В избранном" && now.list === "В список" && now.fav === "В избранное",
        JSON.stringify({ was, now }));

      // Сбой соцсети без памяти — не выход: сервер отказывает в подключении (1013), а гостевой hello при /auth/me с
      // unavailable вкладку не разлогинивает — шапка и своё на месте
      state.signedOut = false;
      const signed = () => page.evaluate(() => !!document.querySelector("#avAccountBtn"));
      for (const [how, setUp, reconnects] of [["the server refuses with 1013", () => { live.refuse = 1013; }, false],
        ["a guest hello while /auth/me is unavailable", () => { live.user = null; state.unsure = true; }, true]]) {
        await page.goto(SITE + "/anime/16498", { waitUntil: "domcontentloaded" }); await settle(page, 4000);
        setUp();
        for (const ws of live.sockets) await ws.close({ code: 1001 });
        await settle(page, 3500);
        // переподключение было (гостевой hello дошёл) или его не пустили (1013)
        const kept = { ...(await mine()), signed: await signed(), connected: live.sockets.length };
        live.refuse = null; live.user = USER.id; state.unsure = false;
        await check(page, `account-deleted ${tag}: an outage is not a logout — ${how}`,
          kept.list === "Смотрю" && kept.fav === "В избранном" && kept.signed && (kept.connected > 0) === reconnects,
          JSON.stringify(kept));
      }

      // Вкладка пропустила 4001 (связь рвалась) и подключилась гостем: hello.user_id null — тоже конец сессии
      state.signedOut = false;
      await page.goto(SITE + "/my/friends", { waitUntil: "domcontentloaded" }); await settle(page, 1200);
      live.user = null;
      state.signedOut = true;
      for (const ws of live.sockets) await ws.close({ code: 1001 });
      await settle(page, 3500);  // переподключение — через секунду
      live.user = USER.id;
      const missed = await page.evaluate(() => ({ rows: document.querySelectorAll(".friends__item").length,
        login: [...document.querySelectorAll("header a, header button")].some(el => /Войти/.test(el.textContent)),
        dialog: !!document.querySelector(".gone-overlay") }));
      await check(page, `account-deleted ${tag}: a guest hello after a missed 4001 ends the session too`,
        missed.rows === 0 && missed.login && !missed.dialog, JSON.stringify(missed));

      // Свой выход: сервер закрывает сокет этой вкладки (4001) до ответа /auth/logout — страница рисуется один раз,
      // без мелькания /login
      state.signedOut = false;
      await page.goto(SITE + "/my/friends", { waitUntil: "domcontentloaded" }); await settle(page, 1200);
      await page.route(/\/auth\/logout/, async route => {
        state.signedOut = true;
        for (const ws of live.sockets) await ws.close({ code: 4001 });
        await page.waitForTimeout(300);
        return json(route, { ok: true });
      });
      await page.evaluate(() => {
        const push = history.pushState.bind(history);
        window.__navs = [];
        history.pushState = (s, t, u) => { window.__navs.push(String(u)); return push(s, t, u); };
      });
      await page.click("#avAccountBtn"); await page.waitForTimeout(300);
      await page.locator("[data-logout]").filter({ visible: true }).first().click();
      await settle(page, 1500);
      const out = await page.evaluate(() => ({ path: location.pathname, navs: window.__navs }));
      await check(page, `account-deleted ${tag}: own logout lands on the home page once, without /login`,
        out.path === "/" && !out.navs.some(u => u.startsWith("/login")) && out.navs.filter(u => u === "/").length === 1,
        JSON.stringify(out));
      await page.unroute(/\/auth\/logout/);

      // Конец сессии с причиной account_deleted: то же и окно «Аккаунт удалён»
      state.signedOut = false;
      await page.goto(SITE + "/my/friends", { waitUntil: "domcontentloaded" }); await settle(page, 1200);
      state.signedOut = true;
      for (const ws of live.sockets) await ws.close({ code: 4001, reason: "account_deleted" });
      await settle(page, 1500);
      const gone = await page.evaluate(() => {
        const box = document.querySelector(".gone-overlay");
        const link = box?.querySelector("a.ed-btn");
        return { rows: document.querySelectorAll(".friends__item").length, title: box?.querySelector(".ed-dialog__title")?.textContent.trim(),
          text: box?.querySelector(".ed-dialog__text")?.textContent.trim(), link: link?.textContent.trim(), target: link?.target,
          ok: box?.querySelector("button.ed-btn--primary")?.textContent.trim() };
      });
      await check(page, `account-deleted ${tag}: account_deleted — the page as a guest and «Аккаунт удалён»`,
        gone.rows === 0 && gone.title === "Аккаунт удалён" && gone.ok === "Понятно" && gone.target === "_blank"
        && /^Его можно восстановить в .+ в течение 12 месяцев — списки и история на AsoPlay вернутся\.$/.test(gone.text || "")
        && /^Восстановить в .+$/.test(gone.link || ""), JSON.stringify(gone));
      await shot(page, `account-deleted-${tag}-window`);
      await page.click(".gone-overlay button.ed-btn--primary"); await page.waitForTimeout(300);
      await check(page, `account-deleted ${tag}: «Понятно» closes the window`, !(await page.$(".gone-overlay")));
      await check(page, `account-deleted ${tag}: no JS errors`, !errors.length, errors.join(" | "));
      await ctx.close();
    }
  },
};
