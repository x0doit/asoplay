/*
 * Окно «Поделиться» (js/account/repost.js, repost-html.js): гостю — окно входа; запрос — с тайтлом и серией;
 * предпросмотр карточки из card в обеих вкладках; кому писать нельзя — неактивны; выбор — до max, лишний — с
 * подсказкой сайта; поиск оставляет выбранных; кнопки неактивны, пока идёт запрос; итог — с формами числа сайта и
 * причинами; тексты отказа и 5xx; 401 — окно входа.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Модули грузятся из исходника, их импорты (context.js, ui.js, gate.js) подменяются: _plural — настоящий из ui.js.
 * Документа нет: окно — несколько элементов-подделок, собранных по разметке _html (id, строки списка, вкладки).
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");

const JS = join(__dirname, "..", "js", "account");
const read = (file) => readFileSync(join(JS, file), "utf8");
const asUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
const STUBS = {
  "./context.js": [
    "export const ctx = globalThis.repostCtx;",
    "export const _fetchJson = (...a) => globalThis.fetchJson(...a);",
    "export const esc = (s) => String(s).replace(/[&<>\"']/g, (c) => `&#${c.charCodeAt(0)};`);",
    'export const socialSiteName = () => "Anime Social";',
  ].join("\n"),
  "./ui.js": "export const _openDialog = (...a) => globalThis.openDialog(...a);\n" +
    read("ui.js").match(/export function _plural\(n, forms\) \{[\s\S]*?\r?\n\}\r?\n/)[0],
  "./gate.js": "export const openGate = (kind) => globalThis.gates.push(kind);",
};
const swap = (code) => code.replace(/ from "(\.\/[a-z-]+\.js)";/g, (line, path) => {
  assert.ok(path in STUBS, `no stand-in for ${path}`);
  return ` from "${asUrl(STUBS[path])}";`;
});
STUBS["./repost-html.js"] = swap(read("repost-html.js"));
globalThis.repostCtx = { state: { user: { id: 7 } } };
const load = () => Promise.all([import(asUrl(swap(read("repost.js")))), import(asUrl(STUBS["./repost-html.js"]))]);
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** Элемент-подделка: атрибуты, обработчики, click (неактивный — без события) и input. */
function el(props = {}) {
  return {
    hidden: false, disabled: false, textContent: "", value: "", attrs: {}, dataset: {}, handlers: {},
    classList: { toggle() {} }, focus() {}, querySelector: () => null, ...props,
    getAttribute(name) { return this.attrs[name] ?? null; },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    addEventListener(type, fn) { this.handlers[type] = fn; },
    click() { return this.disabled ? undefined : this.handlers.click?.({ target: this }); },
    input(value) { this.value = value; return this.handlers.input?.({ target: this }); },
  };
}

/** Окно по разметке: поля по id, строки списка, вкладки и панели; box.outerHTML — итог после замены. */
function dialogOf(html, opts) {
  const ids = Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => [`#${id}`, el()]));
  if (ids["#avRepostSend"]) ids["#avRepostSend"].disabled = true;
  const row = new RegExp('class="repost-chat" data-to="([^"]+)" data-search="([^"]*)" aria-pressed="false"' +
    '( disabled)?>[\\s\\S]*?class="repost-chat__name">([^<]*)<', "g");
  const rows = [...html.matchAll(row)].map(([, to, search, off, name]) => {
    const r = el({ disabled: Boolean(off), dataset: { to, search }, querySelector: () => ({ textContent: name }) });
    r.attrs["aria-pressed"] = "false";
    return r;
  });
  const named = { ".repost-box__picked": el(), ".repost-box__none": el({ hidden: true }) };
  const tabs = ["wall", "msg"].map((name) => el({ dataset: { repostTab: name } }));
  const panes = ["wall", "msg"].map((name) => el({ dataset: { repostPane: name }, hidden: name !== "wall" }));
  const box = el({ querySelector: (sel) => ids[sel] || named[sel] || null,
    querySelectorAll: (sel) => ({ ".repost-chat": rows, "[data-repost-tab]": tabs, "[data-repost-pane]": panes })[sel],
  });
  const dialog = { html, opts, closed: false, close() { this.closed = true; },
    el: { querySelector: (sel) => (sel === ".repost-box" ? box : null) } };
  return Object.assign(dialog, { box, rows, ids, named });
}

/** Мир проверки: окна, окна входа и запросы; answer(path, opts) — ответ сервера. */
function world(answer) {
  const w = { dialogs: [], requests: [] };
  globalThis.gates = w.gates = [];
  globalThis.openDialog = (cls, html, opts) => { const d = dialogOf(html, opts); w.dialogs.push(d); return d; };
  globalThis.fetchJson = (path, opts) => { w.requests.push([path, opts && opts.body]); return answer(path, opts); };
  return w;
}
const TARGETS = {
  card: { url: "https://asoplay.test/anime/52991-frieren/?ep=5&chat=0", title: "Фрирен",
    description: "Эльфийка <b>Фрирен</b>", image: "https://asoplay.test/proxy/img?url=x", badge: "5 серия",
    facts: ["ТВ-сериал", "2023"], action: "Смотреть 5 серию", icon: "play" },
  max: 2, text_max: { wall: 5000, message: 4000 }, items: [
    { to: "u1", talk: false, name: "Аня", avatar: null, can_send: true },
    { to: "t2", talk: true, name: "Клуб", avatar: null, can_send: true },
    { to: "u3", talk: false, name: "Миша", avatar: null, can_send: true },
    { to: "u4", talk: false, name: "Боб", avatar: null, can_send: false }] };
/** Ответ, который приходит, когда скажут: open(значение) или fail(ошибка). */
function deferred() {
  let open, fail;
  const p = new Promise((resolve, reject) => { open = resolve; fail = reject; });
  return { p, open, fail };
}

test("a guest gets the sign-in window and nothing is asked", async () => {
  const [{ openRepost }] = await load();
  const w = world(() => assert.fail("no request for a guest"));
  globalThis.repostCtx.state.user = null;
  await openRepost({ malId: 52991 });
  globalThis.repostCtx.state.user = { id: 7 };
  assert.deepEqual([w.gates, w.requests, w.dialogs.length], [["repost"], [], 0]);
});

test("both tabs preview the card; a pick stops at max; search keeps the picked", async () => {
  const [{ openRepost }] = await load();
  const w = world(async () => TARGETS);
  await openRepost({ malId: 52991, ep: 5 });
  const d = w.dialogs[0];
  assert.equal(w.requests[0][0], "/account/repost/targets?mal_id=52991&ep=5");
  assert.match(d.html, /Поделиться серией 5<\/h2>/);
  assert.doesNotMatch(d.html, /repost-box__line|repost-link/, "no episode line and no link card: the card has it");
  const frame = '<span class="repost-card__frame"><img src="https://asoplay.test/proxy/img?url=x"';
  assert.ok(d.html.includes(`<div class="repost-card">${frame}`), "the wall card starts with the 16:9 frame");
  assert.ok(d.html.includes('__title">Фрирен</span><span class="repost-card__chips"><span class="repost-card__chip ' +
    'is-on">5 серия</span><span class="repost-card__chip">ТВ-сериал</span>'), "title, the episode chip, the facts");
  assert.ok(d.html.includes('<i class="fas fa-play" aria-hidden="true"></i>Смотреть 5 серию</span>' +
    '<span class="repost-card__descr">Эльфийка &#60;b&#62;Фрирен&#60;/b&#62;</span>'), "the action, plain text");
  assert.match(d.html, /<div class="repost-card repost-card--msg">/);
  assert.match(d.html, /id="avRepostText" rows="3" maxlength="5000"/);
  const [anya, club, misha, bob] = d.rows;
  assert.deepEqual(d.rows.map((r) => r.disabled), [false, false, false, true]);
  assert.match(d.html, /Боб<\/span><span class="repost-chat__sub">Не принимает сообщения/);
  assert.match(d.html, /is-talk[^>]*>К<\/span>.*Клуб<\/span><span class="repost-chat__sub">Беседа/);
  assert.deepEqual([d.named[".repost-box__picked"].textContent, d.ids["#avRepostSend"].disabled],
    ["Выберите, кому отправить, — до 2", true]);
  [anya, club, bob].forEach((r) => r.click());
  assert.deepEqual(d.rows.map((r) => r.attrs["aria-pressed"]), ["true", "true", "false", "false"]);
  assert.equal(d.ids["#avRepostMsgNote"].textContent, "", "a click on an inactive row changes nothing");
  misha.click();
  assert.equal(misha.attrs["aria-pressed"], "false");
  assert.deepEqual([d.ids["#avRepostMsgNote"].textContent, d.named[".repost-box__picked"].textContent],
    ["За раз — не больше 2 переписок", "Выбрано: 2 из 2"]);
  d.ids["#avRepostFind"].input(" МИШ ");
  assert.deepEqual(d.rows.map((r) => r.hidden), [false, false, false, true]);
  anya.click();
  club.click();
  d.ids["#avRepostFind"].input("zzz");
  assert.deepEqual([d.rows.every((r) => r.hidden), d.named[".repost-box__none"].hidden], [true, false]);
});

test("«Отправить» is inactive while it runs; the result has the site's forms and the reasons", async () => {
  const [{ openRepost }, html] = await load();
  const sending = deferred();
  const w = world(async (path) => (path.startsWith("/account/repost/targets") ? { ...TARGETS, max: 10 } : sending.p));
  await openRepost({ malId: 52991, ep: 5 });
  const d = w.dialogs[0];
  d.rows.slice(0, 3).forEach((r) => r.click());
  d.ids["#avRepostMsg"].value = "Глянь";
  d.ids["#avRepostSend"].click();
  assert.equal(d.ids["#avRepostSend"].disabled, true);
  assert.deepEqual(w.requests[1],
    ["/account/repost/send", { mal_id: 52991, ep: 5, to: ["u1", "t2", "u3"], text: "Глянь" }]);
  sending.open({ sent: ["u1", "t2"], failed: [{ to: "u3", reason: "privacy" }] });
  await settled();
  assert.match(d.box.outerHTML, /Отправлено в 2 переписки/);
  assert.match(d.box.outerHTML, /Не отправлено: Миша — не принимает сообщения/);
  assert.deepEqual([1, 2, 5, 21].map(html._sentText),
    ["Отправлено", "Отправлено в 2 переписки", "Отправлено в 5 переписок", "Отправлено в 21 переписку"]);
  assert.deepEqual([1, 2, 10].map(html._maxText),
    ["За раз — не больше 1 переписки", "За раз — не больше 2 переписок", "За раз — не больше 10 переписок"]);
});

test("nothing sent keeps the window; a refusal and 5xx have their texts; 401 on publish asks to sign in", async () => {
  const [{ openRepost }, html] = await load();
  assert.deepEqual([403, 451, 503].map((status) => html._failText({ status }, "AnimeSocial")),
    ["Сейчас это нельзя опубликовать.", "Сейчас это нельзя опубликовать.", "Не получилось. Попробуйте чуть позже."]);
  const publishing = deferred();
  const w = world(async (path) => {
    if (path.startsWith("/account/repost/targets")) return TARGETS;
    return path.endsWith("/send") ? { sent: [], failed: [{ to: "t2", reason: "not_found" }] } : publishing.p;
  });
  await openRepost({ malId: 52991 });
  const d = w.dialogs[0];
  assert.match(d.html, /Поделиться<\/h2>/);
  d.rows[1].click();
  d.ids["#avRepostSend"].click();
  await settled();
  assert.deepEqual([d.ids["#avRepostMsgNote"].textContent, d.ids["#avRepostSend"].disabled, d.box.outerHTML],
    ["Не отправлено: Клуб — вы не в беседе", false, undefined]);
  d.ids["#avRepostText"].value = "Смотрите";
  d.ids["#avRepostPublish"].click();
  assert.equal(d.ids["#avRepostPublish"].disabled, true);
  assert.deepEqual(w.requests.at(-1), ["/account/repost/wall", { mal_id: 52991, ep: null, text: "Смотрите" }]);
  publishing.fail(Object.assign(new Error("401"), { status: 401 }));
  await settled();
  assert.deepEqual([d.closed, w.gates], [true, ["repost"]]);
});
