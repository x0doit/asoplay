/*
 * Ленивые части аккаунта (js/shared/lazy.js, js/account/lazy-views.js, два ребра js/account/events.js): часть — одной
 * волной (modulepreload на все адреса таблицы #av-lazy-parts, каждый один раз), потом модуль из import(); не загрузился —
 * просьба перезагрузить по действию человека и молча в фоне; страница, с которой ушли, пока шёл её модуль, не
 * рисуется; профиль и настройки события берут, только когда их страница на экране, и после загрузки проверяют заново.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const JS = join(__dirname, "..", "js");
const ORIGIN = "https://asoplay.test/design/EDDAS/js/";
const NAMES = [["viewLogin", "./login-page.js"], ["viewMyFavorites", "./continue.js"], ["viewMyContinue", "./continue.js"],
  ["viewMyLists", "./my-lists.js"], ["viewMySettings", "./settings.js"], ["viewMyFriends", "./friends-page.js"],
  ["viewProfile", "./profile.js"], ["openVideoReport", "./report.js"], ["openRepost", "./repost.js"],
  ["maybeOfferLocalImport", "./local-import.js"]];

/** Модуль как скрипт контекста: без строк import и слова export; import.meta.url — его адрес, import("…") — __import. */
function script(rel) {
  return readFileSync(join(JS, rel), "utf8").replace(/^import [^;]+;\n/gm, "").replace(/^export /gm, "")
    .replace(/import\.meta\.url/g, JSON.stringify(`${ORIGIN}${rel}?v=1`))
    .replace(/\bimport\((["'][^"']+["'])\)/g, "__import($1)");
}

/** Документ с таблицей частей; <head> копит ссылки; __import(spec) ждёт ворот gates[spec] и отдаёт mods[spec] (или
 *  падает для fail); askReload считается. files — модули контекста по порядку. */
function world(files, { table = {}, mods = {}, fail = [] } = {}) {
  const head = [], gates = {}, asked = [], imported = [], handlers = {}, elements = {};
  const context = vm.createContext({
    URL, Promise, console, routeVersion: 0, ctx: { state: { user: { id: 1 } } }, renderHeader: () => {},
    _sessionEnded: () => {}, _storeListEntry: (e) => e, onListUpdated: () => {}, _progressQueues: new Map(),
    _titleFriends: null, askReload: () => asked.push(1), CustomEvent: class {},
    window: { addEventListener: () => {}, dispatchEvent: () => {} },
    document: {
      head: { append: (el) => head.push(el) }, createElement: (tag) => ({ tag }),
      getElementById: (id) => (id === "av-lazy-parts" ? { textContent: JSON.stringify(table) } : null),
      querySelector: (sel) => elements[sel] || null,
      addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); },
    },
    __import: async (spec) => {
      imported.push(spec);
      if (gates[spec]) await gates[spec].promise;
      if (fail.includes(spec)) throw new Error("load failed");
      return mods[spec];
    },
  });
  for (const rel of files) vm.runInContext(script(rel), context, { filename: rel });
  const fire = (type, detail) => (handlers[type] || []).forEach((fn) => fn({ detail }));
  return { context, head, gates, asked, imported, fire, elements, get: (name) => vm.runInContext(name, context) };
}
const VIEWS = ["shared/lazy.js", "account/lazy-views.js"];
const EVENTS = ["shared/lazy.js", "account/events.js"];
const gate = () => { let open; const promise = new Promise((resolve) => { open = resolve; }); return { promise, open }; };
const settled = () => new Promise((resolve) => setImmediate(resolve));

test("a part goes in one wave: every address of its row becomes a modulepreload link once, then the module", async () => {
  const shown = [];
  const w = world(VIEWS, { table: { "/design/EDDAS/js/account/profile.js": ["/p?v=1", "/a?v=2", "/b?v=3"] },
    mods: { "./profile.js": { viewProfile: (handle, opts) => shown.push([handle, opts]) } } });
  await w.get("viewProfile")("h", { lists: true });
  await w.get("viewProfile")("h2");
  assert.deepEqual(w.head.map((l) => [l.tag, l.rel, l.href]),
    [["link", "modulepreload", "/p?v=1"], ["link", "modulepreload", "/a?v=2"], ["link", "modulepreload", "/b?v=3"]]);
  assert.deepEqual([w.imported, shown], [["./profile.js", "./profile.js"], [["h", { lists: true }], ["h2", undefined]]]);
});

test("the ten names load their modules and call their functions with the same arguments", async () => {
  const calls = [];
  const mods = {};
  for (const [name, spec] of NAMES) (mods[spec] ||= {})[name] = (...args) => calls.push([name, ...args]);
  const w = world(VIEWS, { mods });
  for (const [name] of NAMES) await w.get(name)(`${name}-arg`);
  // Предложение импорта и прежде было без аргументов
  assert.deepEqual(calls, NAMES.map(([name]) => (name === "maybeOfferLocalImport" ? [name] : [name, `${name}-arg`])));
  assert.deepEqual(w.imported, NAMES.map(([, spec]) => spec));
  assert.equal(w.head.length, 0, "no row in the table — no links, the module loads as before");
});

test("a page left while its module was loading does not draw; the same route draws", async () => {
  const shown = [];
  const w = world(VIEWS, { mods: { "./profile.js": { viewProfile: (h) => shown.push(h) } } });
  w.gates["./profile.js"] = gate();
  const late = w.get("viewProfile")("left");
  w.context.routeVersion = 1;  // переход, пока модуль шёл
  w.gates["./profile.js"].open();
  await late;
  assert.deepEqual(shown, []);
  await w.get("viewProfile")("here");
  assert.deepEqual(shown, ["here"]);
});

test("a failed load asks to reload after a person's action and stays silent in the background", async () => {
  const w = world(VIEWS, { fail: ["./report.js", "./repost.js", "./local-import.js", "./settings.js"] });
  assert.equal(await w.get("openVideoReport")({}), undefined);
  assert.equal(w.asked.length, 1, "the report is a click: ask to reload");
  assert.equal(await w.get("openRepost")({ malId: 1 }), undefined);
  assert.equal(w.asked.length, 2, "«Поделиться» is a click too");
  await w.get("maybeOfferLocalImport")();
  assert.equal(w.asked.length, 2, "the import offer runs in the background: silent");
  await w.get("viewMySettings")();
  assert.equal(w.asked.length, 3, "a page is a person's step too");
});

test("av:me takes the settings module only with «Настройки» on screen and writes only into it still there", async () => {
  const w = world(EVENTS, { mods: { "./settings.js": { _accountKv: (u) => `kv ${u.name}` } } });
  w.fire("av:me", { user: { id: 1, name: "A" } });
  await settled();
  assert.deepEqual(w.imported, [], "no settings page — no module");
  const kv = w.elements["#avSetAccountKv"] = { innerHTML: "", isConnected: true };
  w.fire("av:me", { user: { id: 1, name: "B" } });
  await settled();
  assert.equal(kv.innerHTML, "kv B");
  w.gates["./settings.js"] = gate();
  w.fire("av:me", { user: { id: 1, name: "C" } });
  kv.isConnected = false;  // страницу сменили, пока модуль шёл
  w.gates["./settings.js"].open();
  await settled();
  assert.equal(kv.innerHTML, "kv B");
});

test("av:friend-deleted redraws the shown profile of that friend; no profile on screen — no module", async () => {
  const shown = [];
  const profile = { _profileShown: { id: 7, handle: "h7", lists: true }, viewProfile: (h, o) => shown.push([h, o]) };
  const w = world(EVENTS, { mods: { "./profile.js": profile } });
  w.fire("av:friend-deleted", { user_id: 7 });
  await settled();
  assert.deepEqual([w.imported, shown], [[], []]);
  w.elements[".profile-page"] = {};
  w.fire("av:friend-deleted", { user_id: 8 });
  w.fire("av:friend-deleted", { user_id: 7 });
  await settled();
  // { lists } собран в контексте модуля — сверка через JSON: у объекта другого контекста другой прототип
  assert.deepEqual(JSON.parse(JSON.stringify(shown)), [["h7", { lists: true }]], "only the deleted friend's own profile");
  w.gates["./profile.js"] = gate();
  w.fire("av:friend-deleted", { user_id: 7 });
  delete w.elements[".profile-page"];  // ушли с профиля, пока модуль шёл
  w.gates["./profile.js"].open();
  await settled();
  assert.equal(shown.length, 1);
});
