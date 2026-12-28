/*
 * store по частям (js/account/store-lists.js, store-prefs.js, store-watch.js; сборка — store.js): имена методов в
 * частях не повторяются (разворот молча затёр бы повтор), у собранного store ровно прежние 24 метода, а this у
 * toggleFavorite — собранный store: он зовёт его hasFavorite и setFavorite. Вкладка, открытая до смен в другой, шлёт в
 * настройки и приватность только изменённое поле, а не своё старое состояние целиком.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const DIR = join(__dirname, "..", "js", "account");
const FILES = ["store-lists.js", "store-prefs.js", "store-watch.js", "store.js"];
// Методы прежнего store (d740340) — списком
const STORE_24 = [
  "clearAllHistory", "ensureWatchEntry", "getAutoNext", "getDubPref", "getFavoriteDub", "getListEntry", "getListStatus",
  "getProgress", "getRating", "getWatch", "hasFavorite", "markEpisodeUnwatched", "removeWatch", "saveProgress",
  "sendProgressEvent", "setAutoAddLists", "setAutoNext", "setDubPref", "setFavorite", "setFavoriteDub", "setListStatus",
  "setPrivacy", "setRating", "toggleFavorite",
];

/** Модули частей и сборки как скрипты одного контекста: без строк import, без export перед объявлениями; fetchJson —
 *  подмена _fetchJson (по умолчанию ответ {}). */
function load(state = {}, fetchJson = async () => ({})) {
  const context = vm.createContext({
    ctx: { state }, _fetchJson: fetchJson, openGate: () => {}, _storeListEntry: (entry) => entry,
    _historyQualifiedProgress: () => false, _rememberGuestDub: () => {}, _progressQueues: new Map(),
    _debouncedProgress: () => {},
  });
  for (const file of FILES) {
    const source = readFileSync(join(DIR, file), "utf8").replace(/^import [^;]+;\n/gm, "").replace(/^export /gm, "");
    vm.runInContext(source, context, { filename: file });
  }
  return vm.runInContext("({ storeLists, storePrefs, storeWatch, store })", context);
}

test("the parts share no method name and the assembled store has exactly the 24 old methods", () => {
  const { storeLists, storePrefs, storeWatch, store } = load();
  const keys = [storeLists, storePrefs, storeWatch].flatMap((part) => [...Object.keys(part)]);
  assert.equal(new Set(keys).size, keys.length, `a name repeats across the parts: ${keys.join(", ")}`);
  assert.deepEqual([...Object.keys(store)].sort(), STORE_24);
  assert.equal(keys.length, 24);
});

test("store.toggleFavorite reaches hasFavorite and setFavorite of the assembled store through this", async () => {
  const { store } = load({ user: { id: 1 }, lists: {} });
  const calls = [];
  store.hasFavorite = (malId) => { calls.push(["has", malId]); return false; };
  store.setFavorite = async (malId, on, meta) => { calls.push(["set", malId, on, meta.title]); return on; };
  assert.equal(await store.toggleFavorite(52991, { title: "Frieren" }), true);
  assert.deepEqual(calls, [["has", 52991], ["set", 52991, true, "Frieren"]]);
});

test("a tab opened before changes elsewhere sends only the changed field to privacy and settings", async () => {
  const sent = [];
  // Здесь присутствие ещё видно и автопереход включён: в другой вкладке их уже сменили
  const state = { user: { id: 5 }, autoNext: true, autoAddLists: true,
    privacy: { hide_lists: false, hide_activity: false, hide_presence: false, show_watching: true } };
  // Тела из контекста vm — через JSON: у объектов другого контекста другой прототип
  const { store } = load(state, async (path, opts) => { sent.push(JSON.parse(JSON.stringify([path, opts]))); return {}; });
  await store.setPrivacy({ hide_lists: true });
  await store.setAutoAddLists(false);
  assert.deepEqual(sent, [
    ["/account/privacy", { method: "PUT", body: { hide_lists: true } }],
    ["/account/settings", { method: "PUT", body: { auto_add_lists: false } }],
  ]);
  assert.equal(state.privacy.hide_lists, true);
  assert.equal(state.privacy.show_watching, true);
  assert.equal(state.autoAddLists, false);
});
