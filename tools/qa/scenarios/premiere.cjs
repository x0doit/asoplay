/*
 * Сценарий QA «premiere» — тайтл, который по Jikan ещё «not yet aired» (П10). Сведения тайтла подменены в ответе
 * /proxy/jikan, поиск источников — в ответах /src:
 * - дата прошла, у источника есть серии — поиск идёт, «Ищем серии…» сменяется плеером: список серий и «N эп.»;
 * - дата прошла, серий нет — «Премьера была {дата}» и «Серий пока нет»;
 * - дата впереди (настоящий анонс) — отсчёт, и за ним ни одного поиска, в том числе по поздним названиям Shikimori.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, check, shot, watchConsole } = require("../lib.cjs");
const { routeFetch } = require("../local-names.cjs");

const MAL = 63139;  // Sakamoto Days 2nd Season: анонс, «Tuesdays at 00:00 (JST)», 19.01.2027
const DAY = 86400000;
const past = new Date(Date.now() - 2 * DAY);
const PASSED = {
  status: "Not yet aired", broadcast: "Unknown",
  aired: { from: past.toISOString().slice(0, 10) + "T00:00:00+00:00",
           prop: { from: { day: past.getUTCDate(), month: past.getUTCMonth() + 1, year: past.getUTCFullYear() } } },
};
const json = body => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

// Страница тайтла с подменой: patch — поля сведений Jikan; episodes — серии у найденного источника (null — поиск пуст)
async function openTitle(browser, { patch = null, episodes = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", locale: "ru-RU" });
  const page = await ctx.newPage();
  const errors = [], searched = [];
  page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
  watchConsole(page, errors, "premiere");
  if (patch) {
    await ctx.route(new RegExp(`/proxy/jikan/anime/${MAL}/full`), async route => {
      const res = await routeFetch(route);
      const body = await res.json();
      Object.assign(body.data || body, patch);
      return route.fulfill({ response: res, body: JSON.stringify(body) });
    });
  }
  await ctx.route(/\/src\/(search|episodes|dubs|videos)\?/, route => {
    const kind = new URL(route.request().url()).pathname.split("/").pop();
    if (kind === "search") {
      searched.push(new URL(route.request().url()).searchParams.get("source"));
      return route.fulfill(json(episodes ? [{ key: "qa-anime", title: "Sakamoto Days", mal_id: MAL, year: 2027 }] : []));
    }
    if (kind === "episodes") return route.fulfill(json(episodes || []));
    return route.fulfill(json([]));
  });
  await page.goto(`${SITE}/anime/${MAL}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#avPlayerCard", { timeout: 30000 });
  return { ctx, page, errors, searched };
}
const overlay = page => page.evaluate(() => document.querySelector("#avPlayerOverlay")?.innerText.replace(/\s+/g, " ").trim() || "");

module.exports = {
  async premiere(browser) {
    // Дата прошла, а у источника есть серии: поиск идёт, плеер берёт источник
    let t = await openTitle(browser, { patch: PASSED, episodes: [{ num: 1, title: "Эпизод 1", key: "qa-ep-1" }] });
    const found = await t.page.waitForFunction(() => /^\d+ эп\.$/.test(document.querySelector("#avEpCount")?.textContent || ""),
      null, { timeout: 30000 }).then(() => true, () => false);
    await check(t.page, "premiere: after the date the page searches and a source with episodes plays",
      found && t.searched.length > 0 && !(await t.page.$("#avPlayerOverlay .coming-soon")),
      `searched ${t.searched.length}, count «${await t.page.textContent("#avEpCount").catch(() => "")}»`);
    await check(t.page, "premiere: no page errors when the source is found", !t.errors.length, t.errors.join(" | "));
    await t.ctx.close();

    // Дата прошла, серий нет нигде: «Премьера была {дата}», «Серий пока нет»
    t = await openTitle(browser, { patch: PASSED });
    const passed = await t.page.waitForFunction(() => /Премьера была/.test(document.querySelector("#avPlayerOverlay")?.innerText || ""),
      null, { timeout: 40000 }).then(() => true, () => false);
    const text = await overlay(t.page);
    // Дата премьеры — календарный день из сведений (aired.from), как его показывает страница
    const date = new Date(Date.UTC(past.getUTCFullYear(), past.getUTCMonth(), past.getUTCDate()))
      .toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    await check(t.page, "premiere: after the date with no episodes — «Премьера была {дата}» and «Серий пока нет»",
      passed && text.includes(`Премьера была ${date}`) && text.includes("Серий пока нет") && t.searched.length > 0, text);
    await shot(t.page, "premiere-passed");
    await check(t.page, "premiere: no page errors after the date", !t.errors.length, t.errors.join(" | "));
    await t.ctx.close();

    // Дата впереди: отсчёт и ни одного поиска — даже когда придут названия Shikimori и AniList
    t = await openTitle(browser);
    const counting = await t.page.waitForSelector("#avPlayerOverlay .coming-timer", { timeout: 30000 }).then(() => true, () => false);
    await t.page.waitForTimeout(8000);
    await check(t.page, "premiere: ahead — a countdown and no search behind it, late titles included",
      counting && t.searched.length === 0, `searched ${t.searched.length}: ${t.searched.join(", ")} | ${await overlay(t.page)}`);
    await shot(t.page, "premiere-ahead");
    await check(t.page, "premiere: no page errors before the date", !t.errors.length, t.errors.join(" | "));
    await t.ctx.close();
  },
};
