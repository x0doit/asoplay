/*
 * Сценарий QA «render-once» — сетка тайтлов рисуется один раз (js/app/cards.js renderGrid): повторы по названиям Jikan
 * убраны в данных до отрисовки, поэтому после первой отрисовки ни одна карточка .av-card не удаляется, а обложки
 * карточек, которые страница запросила, все стоят в итоговой сетке. ПК и телефон: /catalog, его вторая страница и
 * главная. В каталоге по популярности нарисован ответ Jikan без продолжений («Атака титанов» 2 и 3, «Моя геройская
 * академия» 2 и 3), в его порядке: первые сезоны и «Атака титанов» 3, часть 2 — на месте. Строкой info — повторы, видные
 * только по русским названиям: названия Jikan у них разные, и сетка их оставляет.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { readFileSync } = require("fs");
const path = require("path");
const { SITE, check, shot, settle } = require("../lib.cjs");

const PROXY = "/proxy/img?url=";
const SEQUELS = [25777, 35760, 33486, 36456];
const PAGES = [["/catalog", "catalog"], ["/catalog?page=2", "catalog-page2"], ["/", "home"]];
const original = src => (src.includes(PROXY) ? decodeURIComponent(src.slice(src.indexOf(PROXY) + PROXY.length)) : src);
// normTitle сайта — тот же текст js/app/text.js (импортов у модуля нет)
const TEXT_JS = path.join(__dirname, "..", "..", "..", "design", "EDDAS", "js", "app", "text.js");
const text = () => import(`data:text/javascript;base64,${readFileSync(TEXT_JS).toString("base64")}`);

// С первой строки страницы: каждая карточка, что появилась (mal_id, обложка) и что исчезла (mal_id, название)
function watchCards() {
  const log = window.__avCards = { added: [], removed: [] };
  const cards = n => (n.nodeType !== 1 ? [] : n.matches(".av-card") ? [n] : [...n.querySelectorAll(".av-card")]);
  const cover = c => c.querySelector(".av-card-img img")?.getAttribute("src") || "";
  new MutationObserver(list => list.forEach(m => {
    m.addedNodes.forEach(n => cards(n).forEach(c => log.added.push({ mal: c.dataset.mal, src: cover(c) })));
    m.removedNodes.forEach(n => cards(n).forEach(c => log.removed.push({ mal: c.dataset.mal,
      title: (c.querySelector(".av-card-title")?.textContent || "").trim() })));
  })).observe(document, { childList: true, subtree: true });
}

async function visit(browser, viewport, name, url, label) {
  const ctx = await browser.newContext({ viewport, locale: "ru-RU", isMobile: viewport.width < 768,
    hasTouch: viewport.width < 768 });
  await ctx.addInitScript(watchCards);
  const page = await ctx.newPage();
  const asked = new Set(), pending = [];
  // Обложка запрошена и отдана (200): та, что не загрузилась, честно заменяется обложкой Shikimori
  page.on("requestfinished", r => { if (r.url().includes(PROXY)) pending.push(r.response().then(resp => {
    if (resp?.status() === 200) asked.add(original(r.url()));
  }).catch(() => {})); });
  let jikan = null;  // ответ Jikan на страницу каталога — для продолжений
  page.on("response", resp => {
    if (!jikan && /\/proxy\/jikan\/anime\?/.test(resp.url())) jikan = resp.json().catch(() => null);
  });
  await page.goto(SITE + url, { waitUntil: "domcontentloaded" }); await settle(page, 5000);
  await Promise.all(pending);
  const log = await page.evaluate(() => window.__avCards);
  const final = await page.$$eval(".av-card", cs => cs.map(c => ({ mal: c.dataset.mal, grid: c.parentElement?.id || "",
    src: c.querySelector(".av-card-img img")?.getAttribute("src") || "",
    title: (c.querySelector(".av-card-title")?.textContent || "").trim() })));
  const where = `${name}, ${label}`;
  const removed = log.removed.map(c => c.mal);
  await check(page, `render-once (${where}): no card is removed after the first render`,
    log.added.length > 0 && removed.length === 0,
    `drawn ${log.added.length}, removed ${removed.length}${removed.length ? ` (${removed.join(", ")})` : ""}`);
  const drawn = new Set(log.added.map(c => original(c.src)).filter(Boolean));
  const kept = new Set(final.map(c => original(c.src)).filter(Boolean));
  const covers = [...asked].filter(u => drawn.has(u));
  const lost = covers.filter(u => !kept.has(u));
  await check(page, `render-once (${where}): every card cover the page asked for is in the final grid`,
    final.length > 0 && lost.length === 0,
    `card covers asked ${covers.length}, not in the final grid ${lost.length}; cards ${final.length}`);
  if (label === "catalog") {
    // Нарисовано = ответ Jikan без продолжений SEQUELS, в его порядке: первые сезоны и «Season 3 Part 2» (38524, если
    // он есть в ответе) — на месте
    const data = (await jikan)?.data || [];
    const inData = SEQUELS.filter(id => data.some(a => a.mal_id === id));
    const want = [...new Set(data.map(a => a.mal_id))].filter(id => !SEQUELS.includes(id));
    const got = final.map(c => Number(c.mal));
    const same = want.length > 0 && got.length === want.length && got.every((id, i) => id === want[i]);
    const extra = got.filter(id => !want.includes(id)), missing = want.filter(id => !got.includes(id));
    const aot3p2 = !data.some(a => a.mal_id === 38524) ? "not in the answer" : got.includes(38524) ? "drawn" : "NOT drawn";
    await check(page, `render-once (${where}): drawn = the Jikan answer without the sequels, in its order`,
      inData.length === SEQUELS.length && same,
      `in the Jikan answer ${data.length}, sequels in it ${inData.length}/${SEQUELS.length}; drawn ${got.length} of ` +
      `${want.length} wanted${extra.length ? `; not wanted ${extra.join(", ")}` : ""}` +
      `${missing.length ? `; missing ${missing.join(", ")}` : ""}; 38524 ${aot3p2}`);
  }
  // Повторы считаются внутри одной сетки: на главной один тайтл может стоять и в «Топе», и в «Сейчас смотрят»
  const { normTitle } = await text();
  const byTitle = new Map();
  for (const c of final) {
    const key = `${c.grid}\n${normTitle(c.title)}`;
    byTitle.set(key, [...(byTitle.get(key) || []), c.title]);
  }
  const repeats = [...byTitle.values()].filter(v => v.length > 1);
  console.log(`  info render-once (${where}): repeats seen only by Russian titles ${repeats.length}` +
    (repeats.length ? `: ${repeats.map(v => v.join(" / ")).join("; ")}` : ""));
  await shot(page, `render-once-${name}-${label}`, viewport.width >= 768);
  await ctx.close();
}

module.exports = {
  async renderOnce(browser) {
    const screens = [[{ width: 1280, height: 860 }, "desktop"], [{ width: 375, height: 812 }, "phone"]];
    for (const [viewport, name] of screens) {
      for (const [url, label] of PAGES) await visit(browser, viewport, name, url, label);
    }
  },
};
