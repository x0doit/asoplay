/*
 * Клавиши плеера с фокусом на странице (js/player/keys.js): ← → и пробел — нашему кадру; ↑ и ↓ — нашему кадру или
 * громкостью Kodik по правилу, как у YouTube: играет или во весь экран — громкость; на паузе — громкость, если
 * последним нажимали по блоку плеера или фокус ушёл в его кадр, иначе страница листается. Поля ввода, открытое окно,
 * Ctrl/Alt/Meta, пробел на кнопке и стрелки в меню — мимо плеера; страница не листается, только когда клавиша ушла ему.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const source = readFileSync(join(__dirname, "..", "js", "player", "keys.js"), "utf8");
const keys = import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const BOX = "#avPlayerCard, .ep-panel";
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Простой селектор: «#id», «.class», «tag», «tag[attr]», «[attr]», «[attr='v']», contenteditable. */
function matchOne(node, sel) {
  if (sel === "[contenteditable]:not([contenteditable='false'])") {
    return "contenteditable" in node.attrs && node.attrs.contenteditable !== "false";
  }
  if (sel.startsWith("#")) return node.attrs.id === sel.slice(1);
  if (sel.startsWith(".")) return (node.attrs.class || "").split(" ").includes(sel.slice(1));
  const m = /^([a-z]*)(?:\[([\w-]+)(?:='([^']*)')?\])?$/.exec(sel);
  if (!m) throw new Error(`selector ${sel}`);
  const [, tag, attr, value] = m;
  const has = attr in node.attrs && (value === undefined || node.attrs[attr] === value);
  return (!tag || node.tag === tag) && (!attr || has);
}

/** Узел страницы: тег, атрибуты, родитель, closest по списку селекторов через запятую. */
function node(tag, attrs = {}, parent = null) {
  return { tag, tagName: tag.toUpperCase(), attrs, parent, isContentEditable: attrs.contenteditable === "true",
    closest(list) {
      for (let n = this; n; n = n.parent) if (list.split(",").some((s) => matchOne(n, s.trim()))) return n;
      return null;
    },
    contains(other) { for (let n = other; n; n = n.parent) if (n === this) return true; return false; } };
}

/** Страница с плеером target ("frame", "old-frame", "kodik", null) и состоянием видео; блок плеера — card. */
async function page({ target, playing = false, fullscreen = false }) {
  const { bindPlayerKeys } = await keys;
  const body = node("body");
  const card = node("section", { id: "avPlayerCard" }, body);
  const iframe = node("iframe", { class: "player-frame" }, card);
  const outside = node("h1", {}, body);
  const on = {};
  const listen = (type, fn) => { (on[type] ||= []).push(fn); };
  const unlisten = (type, fn) => { on[type] = (on[type] || []).filter((h) => h !== fn); };
  const doc = { body, activeElement: body, modal: false,
    querySelector: (sel) => (sel === "[aria-modal='true']" && doc.modal ? node("div") : null),
    addEventListener: listen, removeEventListener: unlisten };
  globalThis.document = doc;
  globalThis.window = { addEventListener: (t, fn) => listen(`window:${t}`, fn),
    removeEventListener: (t, fn) => unlisten(`window:${t}`, fn) };
  const sent = [], steps = [], video = { playing, fullscreen };
  const resolved = target === "frame" ? { frame: { postMessage: (m) => sent.push(m.key) }, volumeKeys: true }
    : target === "old-frame" ? { frame: { postMessage: (m) => sent.push(m.key) }, volumeKeys: false }
    : target === "kodik" ? { volume: (dir) => steps.push(dir) } : null;
  const unbind = bindPlayerKeys(() => resolved,
    { playing: () => video.playing, fullscreen: () => video.fullscreen, box: BOX });
  const press = (key, mods = {}) => {
    let prevented = false;
    const event = { key, defaultPrevented: false, preventDefault: () => { prevented = true; }, ...mods };
    (on.keydown || []).forEach((fn) => fn(event));
    return prevented;
  };
  const touch = (el) => (on.pointerdown || []).forEach((fn) => fn({ target: el }));
  const focusFrame = async () => {
    doc.activeElement = iframe;
    (on["window:blur"] || []).forEach((fn) => fn({}));
    await tick();
    doc.activeElement = body;
  };
  return { doc, sent, steps, press, touch, focusFrame, unbind, video, card, outside, on,
    focus: (el) => (on.focusin || []).forEach((fn) => fn({ target: el })) };
}

test("the rule: playing or full screen — the player; paused — only after a press on the player", async () => {
  const { volumeKeysToPlayer } = await keys;
  const cases = [
    [{ playing: true, fullscreen: false, lastTouch: "page" }, true],
    [{ playing: false, fullscreen: true, lastTouch: null }, true],
    [{ playing: false, fullscreen: false, lastTouch: "player" }, true],
    [{ playing: false, fullscreen: false, lastTouch: "page" }, false],
    [{ playing: false, fullscreen: false, lastTouch: null }, false],
  ];
  for (const [state, expected] of cases) assert.equal(volumeKeysToPlayer(state), expected, JSON.stringify(state));
});

test("← → space go to our frame whatever the state; ↑ ↓ after load on a paused page scroll it", async () => {
  const p = await page({ target: "frame" });
  for (const key of ["ArrowLeft", "ArrowRight", " "]) assert.equal(p.press(key), true, key);
  assert.equal(p.press("ArrowUp"), false, "after load, paused, nothing pressed: the page scrolls");
  assert.deepEqual(p.sent, ["ArrowLeft", "ArrowRight", "Space"]);
});

test("paused: a press on the player block gives ↑ ↓ to it, a press on the page takes them back", async () => {
  const p = await page({ target: "frame" });
  p.touch(p.card);
  assert.equal(p.press("ArrowUp"), true);
  p.touch(p.outside);
  assert.equal(p.press("ArrowDown"), false);
  const episodes = node("button", {}, node("section", { class: "ed-panel ep-panel" }, p.doc.body));
  p.touch(episodes);
  assert.equal(p.press("ArrowDown"), true, "the episode list is part of the player block");
  p.focus(p.outside);
  assert.equal(p.press("ArrowUp"), false, "keyboard focus outside the block counts as the page");
  assert.deepEqual(p.sent, ["ArrowUp", "ArrowDown"]);
});

test("a press on the player block keeps ↑ ↓ with it when the browser moves focus to the page container", async () => {
  // Был в кадре, нажал по месту без фокуса (заголовок списка серий): фокус падает на main с tabindex=-1 вне блока
  const p = await page({ target: "frame" });
  await p.focusFrame();
  const head = node("div", { class: "ed-panel__head" }, node("section", { class: "ed-panel ep-panel" }, p.doc.body));
  p.touch(head);
  p.focus(p.doc.body);
  assert.equal(p.press("ArrowDown"), true, "the press, not the focus it caused, decides");
  p.focus(p.outside);
  assert.equal(p.press("ArrowUp"), false, "a later keyboard focus outside the block is the page again");
});

test("paused: focus that went into the player frame (the window blurs onto it) gives ↑ ↓ to the player", async () => {
  const p = await page({ target: "frame" });
  p.touch(p.outside);
  await p.focusFrame();
  assert.equal(p.press("ArrowUp"), true);
});

test("playing or full screen: ↑ ↓ go to the player even after a press on the page", async () => {
  const p = await page({ target: "frame", playing: true });
  p.touch(p.outside);
  assert.equal(p.press("ArrowDown"), true);
  p.video.playing = false;
  p.video.fullscreen = true;
  assert.equal(p.press("ArrowUp"), true);
  assert.deepEqual(p.sent, ["ArrowDown", "ArrowUp"]);
});

test("Kodik gets ↑ ↓ as a volume step through the Player, none of ← → space; an old frame keeps none", async () => {
  const k = await page({ target: "kodik", playing: true });
  assert.equal(k.press("ArrowUp"), true);
  assert.equal(k.press("ArrowDown"), true);
  assert.deepEqual(k.steps, [1, -1]);
  assert.equal(k.press("ArrowLeft"), false);
  const old = await page({ target: "old-frame", playing: true });
  assert.equal(old.press("ArrowDown"), false);
  const none = await page({ target: null, playing: true });
  for (const key of ["ArrowUp", "ArrowLeft", " "]) assert.equal(none.press(key), false, key);
});

test("typing, a dialog, Ctrl/Alt/Meta, space on a button and arrows in a menu stay away from the player", async () => {
  const p = await page({ target: "frame", playing: true });
  for (const field of [node("input"), node("textarea"), node("select"), node("div", { contenteditable: "true" })]) {
    p.doc.activeElement = field;
    assert.equal(p.press("ArrowUp"), false, field.tag);
  }
  p.doc.activeElement = p.doc.body;
  p.doc.modal = true;
  assert.equal(p.press("ArrowDown"), false);
  p.doc.modal = false;
  for (const mods of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { defaultPrevented: true }]) {
    assert.equal(p.press("ArrowUp", mods), false, JSON.stringify(mods));
  }
  p.doc.activeElement = node("button");
  assert.equal(p.press(" "), false);
  assert.equal(p.press("ArrowUp"), true, "↑ on a plain button still goes to the player");
  p.doc.activeElement = node("button", { role: "menuitem" }, node("div", { role: "menu" }));
  assert.equal(p.press("ArrowDown"), false);
  p.doc.activeElement = node("div", { role: "option", tabindex: "0" }, node("div", { role: "listbox" }));
  assert.equal(p.press("ArrowDown"), false);
  assert.deepEqual(p.sent, ["ArrowUp"]);
});

test("unbinding removes every listener", async () => {
  const p = await page({ target: "frame", playing: true });
  p.unbind();
  for (const type of ["keydown", "pointerdown", "focusin", "window:blur"]) {
    assert.equal((p.on[type] || []).length, 0, type);
  }
});
