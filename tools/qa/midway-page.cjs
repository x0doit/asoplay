/*
 * QA перехода к другому плееру посреди серии (js/player/midway.js), общее для сценариев midway и midway-retry: тайтл
 * «Фрирен» гостем (подмены ответов сервера — до загрузки страницы), перемотки каждого документа (__qaSeeks), адрес
 * кадра в окне плеера и плашка поверх плеера, документ кадра по адресу, ожидание условия, просьба нашего кадра
 * пересоздать его и первое пересоздание. Наш кадр — кадр библиотеки AsoPlayer: команды страницы и события кадра идут
 * через порт MessageChannel, который страница отдаёт кадру с hello.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { SITE, check, liveSocket, settle, watchConsole } = require("./lib.cjs");

const TITLE = "/anime/52991";
const ours = url => /\/player\/frame\?url=/.test(url)
  && /iframeCVH|iframevk|video_ext\.php/i.test(decodeURIComponent(url));
const base = url => String(url || "").split("#")[0];

// Тайтл гостем; routes(page) — подмены ответов сервера до загрузки страницы, tag — сценарий в отчёте о чужих iframe
async function open(browser, { viewport, colorScheme, routes = null, tag = "midway" }) {
  const ctx = await browser.newContext({ viewport, colorScheme, locale: "ru-RU" });
  // В каждом документе: на какие секунды его перематывали — наш кадр командой seek через свой порт, Kodik — его API
  // (controls.js). Порт — из hello окна родителя, тот же, что берёт кадр; он же — __qaPort для ask()
  await ctx.addInitScript(() => {
    window.__qaSeeks = [];
    addEventListener("message", e => {
      const d = e.data, port = e.ports && e.ports[0];
      if (!d || typeof d !== "object") return;
      if (port && e.source === parent && d.asoplayer === 1 && d.type === "command" && d.name === "hello") {
        window.__qaPort = port;
        port.addEventListener("message", m => {
          const c = m.data;
          if (c?.asoplayer === 1 && c.type === "command" && c.name === "seek") window.__qaSeeks.push(c.data?.[0]);
        });
      }
      if (d.key === "kodik_player_api" && d.value?.method === "seek") window.__qaSeeks.push(d.value.seconds);
    });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e.message).slice(0, 200)));
  watchConsole(page, errors, tag);
  await liveSocket(page, null);
  if (routes) await routes(page);
  await page.goto(SITE + TITLE, { waitUntil: "domcontentloaded" });
  return { ctx, page, errors };
}

// Адрес кадра в окне плеера (свойство src — полный адрес: на проде атрибут относительный, /player/frame?url=…, а
// адреса документов кадров у Playwright полные) и плашка поверх плеера
const look = page => page.evaluate(() => ({
  src: document.querySelector("#artplayer iframe")?.src || "",
  notice: document.querySelector("#artplayer .player-shot-notice")?.textContent || "",
}));
// Документ кадра в окне плеера (дочерний кадр страницы с адресом src)
const frameOf = (page, src) => page.frames()
  .find(f => f.parentFrame() === page.mainFrame() && base(f.url()) === base(src));
// Ждать, пока cond(look) не станет правдой, до ms
async function until(page, cond, ms) {
  let now = await look(page);
  for (let i = 0; i < ms / 250 && !cond(now); i++) {
    await page.waitForTimeout(250);
    now = await look(page);
  }
  return now;
}
// Просьба пересоздать кадр — событие refresh из документа нашего кадра через его порт, как его шлёт кадр библиотеки;
// порта за 10 с нет (кадр не библиотеки или страница не связалась с ним) — false
async function ask(page, src, extra = {}) {
  const fr = frameOf(page, src);
  const port = fr && await fr.waitForFunction(() => !!window.__qaPort, null, { timeout: 10000, polling: 250 })
    .then(() => true, () => false);
  if (!port) return false;
  await fr.evaluate(data => window.__qaPort.postMessage({ asoplayer: 1, type: "event", name: "refresh", data }),
    { time: 600, reason: "retries", play: true, ...extra }).catch(() => {});
  return true;
}

// Наш кадр показан и загружен; первая просьба — пересоздание: старое окно отключено, новое — с тем же адресом до #.
// Не вышло — проверка красная и null: иначе вторая просьба стала бы первой, и сценарий покраснел бы не о том
async function rebuilt(t, name) {
  const first = await until(t.page, n => ours(n.src), 30000);
  if (!ours(first.src)) {
    await check(t.page, `midway ${name}: our frame on the title`, false, "no CVH/VK frame in 30 s");
    return null;
  }
  await settle(t.page, 2500);
  const old = await t.page.$("#artplayer iframe");
  if (!await ask(t.page, first.src)) {
    await check(t.page, `midway ${name}: our frame is the AsoPlayer frame`, false, "no port from the page in 10 s");
    return null;
  }
  let gone = false;
  for (let i = 0; i < 40 && !gone; i++) {  // до 10 с: окно заменено
    await t.page.waitForTimeout(250);
    gone = !(await t.page.evaluate(o => o?.isConnected, old).catch(() => false));
  }
  const same = base((await look(t.page)).src) === base(first.src);
  await check(t.page, `midway ${name}: the first request rebuilds the frame`, gone && same,
    `${gone ? "old window gone" : "old window still there"} | ${same ? "same address" : "another address"}`);
  if (!gone || !same) return null;
  await settle(t.page, 2500);
  return first.src;
}

module.exports = { TITLE, ours, base, open, look, frameOf, until, ask, rebuilt };
