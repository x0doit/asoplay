/*
 * Сценарий QA «images» — картинки чужих хостов (js/shared/images.js): все картинки каталога — с нашего адреса
 * /proxy/img (каталог и страница тайтла, ПК и телефон), повторный заход — из кеша браузера без запросов к серверу;
 * картинка, которую сервер не отдал, — один повтор напрямую; адрес, который сервер не примет, — только напрямую; память
 * прежней схемы (av_img_proxy) стирается.
 *
 * Автор: Чепела Даниил Максимович.
 */
const { SITE, check, shot, settle } = require("../lib.cjs");
const { routeFetch } = require("../local-names.cjs");

const PROXY = "/proxy/img?url=";
const CATALOG_HOST = /^https:\/\/(cdn\.myanimelist\.net|s4\.anilist\.co|img\.anili\.st|shikimori\.(io|one))\//;
// Картинка 1×1 вместо обложки, когда сценарию нужен «доступный» MAL
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

// Картинки страницы: адрес из src как есть (через прокси — с исходным адресом внутри) и загрузилась ли она
const pictures = (page, selector = "img") => page.$$eval(selector, (imgs, proxy) => imgs.map(img => {
  const src = img.getAttribute("src") || "";
  const original = src.startsWith(proxy) ? decodeURIComponent(src.slice(proxy.length)) : src;
  return { src, original, viaProxy: src.startsWith(proxy), loaded: img.complete && img.naturalWidth > 0,
           direct: img.dataset.avDirect || "" };
}), PROXY);
const catalogPictures = list => list.filter(p => CATALOG_HOST.test(p.original));
// Ленивые картинки ниже экрана телефона ещё не грузились: загрузка проверяется у видимых
const shownOnScreen = page => page.$$eval(".av-card-img img", imgs => imgs.map(img => img.getBoundingClientRect().top < innerHeight));
const share = list => `${list.filter(p => p.viaProxy).length}/${list.length}`;

// Повторный заход — из кеша браузера. Маршруты Playwright выключают HTTP-кеш, а прогон ставит их каждому контексту
// (заглушка сессии соцсети), поэтому здесь — контекст без них: сессию соцсети глушит CDP (Fetch), не трогая кеш,
// а CDP же видит, какой запрос /proxy/img взят из памяти (requestServedFromCache) или с диска (fromDiskCache)
async function cacheCheck(browser, viewport, name) {
  const ctx = await Object.getPrototypeOf(browser).newContext.call(browser, { viewport, locale: "ru-RU" });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/v2/auth/web/session*" }] });
  cdp.on("Fetch.requestPaused", e => cdp.send("Fetch.fulfillRequest", {
    requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" },
      { name: "Access-Control-Allow-Origin", value: e.request.headers.Origin || SITE },
      { name: "Access-Control-Allow-Credentials", value: "true" }, { name: "Vary", value: "Origin" }],
    body: Buffer.from(JSON.stringify({ ok: true, data: { logged_in: false, user: null } })).toString("base64"),
  }).catch(() => {}));
  await cdp.send("Network.enable");
  const urls = new Map(), hits = new Set(), done = new Set();
  cdp.on("Network.requestWillBeSent", e => { if (e.request.url.includes(PROXY)) urls.set(e.requestId, e.request.url); });
  cdp.on("Network.requestServedFromCache", e => hits.add(e.requestId));
  cdp.on("Network.responseReceived", e => { if (e.response.fromDiskCache) hits.add(e.requestId); });
  cdp.on("Network.loadingFinished", e => done.add(e.requestId));
  await page.goto(SITE + "/catalog", { waitUntil: "domcontentloaded" }); await settle(page, 5000);
  const first = new Set(urls.keys());
  const firstAsked = new Set(urls.values());
  const firstDone = new Set([...first].filter(id => done.has(id)).map(id => urls.get(id)));
  await page.goto(SITE + "/catalog", { waitUntil: "domcontentloaded" }); await settle(page, 4000);
  // Считаются только обложки, чей запрос в первом заходе дошёл до конца (Network.loadingFinished): обложку, которую
  // первый заход не просил или не догрузил, второму взять из кеша неоткуда. Так бывает с повторами каталога: их карточки
  // убираются после ответа Shikimori, и ленивая загрузка успевает (или нет) попросить их обложки
  const again = [...urls.keys()].filter(id => !first.has(id));
  const known = again.filter(id => firstDone.has(urls.get(id)));
  const unfinished = again.filter(id => !firstDone.has(urls.get(id)) && firstAsked.has(urls.get(id)));
  const cached = known.filter(id => hits.has(id));
  await check(page, `images (${name}): a second visit takes the covers from the browser cache`,
    known.length >= 4 && cached.length === known.length,
    `${cached.length}/${known.length} from the cache; first visit did not finish ${unfinished.length}; ` +
    `asked only the second time ${again.length - known.length - unfinished.length}`);
  await ctx.close();
}

async function visit(browser, viewport, name) {
  const ctx = await browser.newContext({ viewport, locale: "ru-RU", isMobile: viewport.width < 768,
    hasTouch: viewport.width < 768 });
  const page = await ctx.newPage();
  const direct = [];
  page.on("request", r => { if (CATALOG_HOST.test(r.url())) direct.push(r.url()); });
  await page.goto(SITE + "/catalog", { waitUntil: "domcontentloaded" }); await settle(page, 5000);
  const all = await pictures(page, ".av-card-img img");
  const visible = await shownOnScreen(page);
  const covers = catalogPictures(all);
  const onScreen = all.filter((p, n) => visible[n]);
  await check(page, `images (${name}): every catalog cover comes from our address`,
    covers.length >= 6 && covers.every(p => p.viaProxy) && onScreen.length > 0 && onScreen.every(p => p.loaded)
      && direct.length === 0,
    `${share(covers)} via /proxy/img, ${onScreen.filter(p => p.loaded).length}/${onScreen.length} on screen loaded, `
      + `${direct.length} direct`);
  await shot(page, `images-${name}-catalog`);

  await page.goto(SITE + "/anime/16498", { waitUntil: "domcontentloaded" }); await settle(page, 7000);
  await page.mouse.wheel(0, 2400); await page.waitForTimeout(1500);
  const onTitle = catalogPictures(await pictures(page));
  await check(page, `images (${name}): the title page's poster, banner and characters come from our address`,
    onTitle.length >= 6 && onTitle.every(p => p.viaProxy) && direct.length === 0,
    `${share(onTitle)} via /proxy/img, ${direct.length} direct`);
  await shot(page, `images-${name}-title`);

  await ctx.close();
  await cacheCheck(browser, viewport, name);
}

module.exports = {
  async images(browser) {
    await visit(browser, { width: 1280, height: 860 }, "desktop");
    await visit(browser, { width: 375, height: 812 }, "phone");

    // Сервер картинку не отдал — один повтор напрямую; адрес со своим портом сервер не примет — сразу напрямую;
    // память прежней схемы стирается при загрузке
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "ru-RU" });
    await ctx.addInitScript(() => {
      if (!sessionStorage.getItem("qa-images-seeded")) {
        sessionStorage.setItem("qa-images-seeded", "1");
        localStorage.setItem("av_img_proxy", JSON.stringify({ "cdn.myanimelist.net": Date.now() + 3600e3 }));
      }
    });
    const page = await ctx.newPage();
    const odd = "https://cdn.myanimelist.net:8443/images/anime/1/1.jpg";
    let broken = "";
    await page.route(/\/proxy\/jikan\//, async route => {
      const resp = await routeFetch(route);
      const json = await resp.json();
      if (json.data?.[1]) json.data[1].images = { jpg: { image_url: odd, large_image_url: odd } };
      broken = json.data?.[0]?.images?.jpg?.large_image_url || json.data?.[0]?.images?.jpg?.image_url || "";
      await route.fulfill({ response: resp, json });
    });
    await page.route(/\/proxy\/img\?url=/, route => (broken && decodeURIComponent(route.request().url()).includes(broken)
      ? route.fulfill({ status: 502, body: "img upstream status", headers: { "cache-control": "no-store" } })
      : route.continue()));
    const directly = [];
    await page.route(/^https:\/\/cdn\.myanimelist\.net(:8443)?\//, route => {
      directly.push(route.request().url());
      return route.fulfill({ contentType: "image/png", body: PIXEL });
    });
    const sent = [];
    page.on("request", r => { if (r.url().includes(PROXY)) sent.push(decodeURIComponent(r.url())); });
    await page.goto(SITE + "/catalog", { waitUntil: "domcontentloaded" }); await settle(page, 5000);
    const [first, second] = await pictures(page, ".av-card-img img");
    await check(page, "images: a cover the server could not give is tried directly once",
      first?.src === broken && first.direct === "1" && first.loaded && directly.includes(broken),
      JSON.stringify({ src: first?.src, direct: first?.direct, loaded: first?.loaded }));
    await check(page, "images: an address the server would refuse is never sent to the proxy",
      second?.src === odd && !sent.some(url => url.includes(":8443")), JSON.stringify(second));
    const memory = await page.evaluate(() => localStorage.getItem("av_img_proxy"));
    await check(page, "images: the old per-host memory is wiped", memory === null, String(memory));
    await shot(page, "images-fallback");
    await ctx.close();
  },
};
