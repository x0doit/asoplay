/*
 * «Неточно?» — поправка краёв зрителем (шаг 3 поиска опенинга, вариант А макета 25.12): маленькая ссылка над кнопкой
 * «Пропустить опенинг» или «Следующая серия» (та — только во весь экран, поэтому у эндинга в окне ссылки нет) и окно
 * со всеми краями, которые можно поправить: «Опенинг — начало, конец», «Эндинг — начало». «Сейчас» берёт время
 * плеера, взятое выделено, рядом «вернуть»; «Сохранить» — POST /src/skip/fix (core/api/sections/sources/skip.py).
 * Окно — над панелью кадра, на месте ссылки и кнопки: перемотка остаётся под рукой. На телефоне не во весь экран —
 * лист снизу, без затемнения, смахивается вниз (SheetDrag); во весь экран — то же окно, что на компьютере. Гостю —
 * «Войдите, чтобы поправить» и «Войти». Своя поправка видна сразу (mine ответа /src/skip), для всех — когда сошлись
 * двое: тогда сервер шлёт кадр skips. Строки — только краёв не из своей разметки Kodik озвучки (fix цепочки,
 * js/player/skip-chain.js). Пока окно открыто, ссылка и кнопки скрыты; новый кадр и уход со страницы окно закрывают.
 * Вид — css/title/09-player-skip-fix.css.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $, BACKEND } from "../app/base.js";
import { state } from "../app/state.js";
import { fetchJson } from "../app/api.js";
import * as account from "../account.js";
import { SheetDrag } from "../shared/sheet-drag.js";

const ROWS = [["op", "op_start", "Начало"], ["op", "op_end", "Конец"], ["ed", "ed_start", "Начало"]];
const GROUPS = { op: "Опенинг", ed: "Эндинг" };
const ERRORS = { 403: "Поправки для этого тайтла выключены.", 409: "У вас другой файл серии — поправить нельзя.",
  422: "Проверьте времена.", 429: "Слишком много поправок за час. Попробуйте позже." };
const GRIP = '<div class="app-sheet__grip" aria-hidden="true"></div>';
const CLOSE = '<button class="sp-fix__icon" type="button" data-fix="close" aria-label="Закрыть" title="Закрыть">'
  + '<i class="fas fa-xmark" aria-hidden="true"></i></button>';
const BACK = '<button class="sp-fix__icon" type="button" data-fix="back" aria-label="Вернуть" title="Вернуть">'
  + '<i class="fas fa-rotate-left" aria-hidden="true"></i></button>';
let moving = null;  // плеер, чьё окно переезжает при входе в полный экран и выходе из него

/** Время строки: м:сс или ч:мм:сс; края нет — «—» */
function clock(value) {
  if (value == null) return "—";
  const s = Math.floor(value), two = n => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`
    : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** Телефон не во весь экран — окно листом снизу */
function sheetMode() {
  return window.matchMedia("(max-width: 767px)").matches && document.fullscreenElement !== $("#avPlayerCard");
}

/** Ссылка «Неточно?» в слое кнопок — создаётся один раз; нет слоя — null */
function link() {
  const layer = $("#avSkips");
  let el = layer?.querySelector(".sp-skip-fix");
  if (layer && !el) {
    el = Object.assign(document.createElement("button"), { type: "button", className: "sp-skip-fix", hidden: true,
      textContent: "Неточно?" });
    layer.appendChild(el);
  }
  return el || null;
}

/** Ссылка и окно по сверке кнопок (js/player/skip.js): edges — края цепочки или null, again — сверить заново. Кадр
 *  сменился — окно закрывается; окно открыто — ссылка и кнопки скрыты; иначе ссылка — над видимой кнопкой, если её
 *  края можно поправить (у «Следующей серии» — только во весь экран, правило CSS) */
export function syncSkipFix(player, edges, again) {
  const el = link(), op = $("#avSkipOp"), next = $("#avSkipNext");
  if (!el) return;
  player._skipEdges = edges;
  if (player._skipFix && player._skipFix.doc !== player._frameSrc()) closeSkipFix(player, false);
  if (player._skipFix) {
    op.hidden = next.hidden = el.hidden = true;
    return;
  }
  const onOp = !op.hidden && !!edges?.fix.op, onNext = !next.hidden && !!edges?.fix.ed;
  el.hidden = !(onOp || onNext);
  el.classList.toggle("is-next", !onOp && onNext);
  el.onclick = () => openSkipFix(player, again);
}

/** Закрыть окно; resync — сверить кнопки заново (не нужно, когда закрывает сама сверка или уход со страницы) */
export function closeSkipFix(player, resync = true) {
  const fix = player._skipFix;
  if (!fix) return;
  player._skipFix = null;
  fix.el?.remove();
  if (resync) fix.again();
}

/** Открыть окно: строки краёв, которые можно поправить, со значениями цепочки */
function openSkipFix(player, again) {
  const edges = player._skipEdges, rows = edges ? ROWS.filter(([group]) => edges.fix[group]) : [];
  if (!rows.length) return;
  const initial = Object.fromEntries(rows.map(([, edge]) => [edge, edges.raw[edge]]));
  player._skipFix = { doc: player._frameSrc(), rows, initial, values: { ...initial }, again, guest: !state.user };
  if (!moving) document.addEventListener("fullscreenchange", () => { if (moving?._skipFix) render(moving); });
  moving = player;
  render(player);
  again();
}

/** Нарисовать окно заново — в слое кнопок или листом внизу страницы, по режиму; фокус — на первое действие */
function render(player) {
  const fix = player._skipFix, sheet = sheetMode(), place = sheet ? document.body : $("#avSkips");
  fix.el?.remove();
  if (!place) return;
  const el = document.createElement("div");
  el.className = sheet ? "sp-fix sp-fix--sheet" : "sp-fix";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Поправить время опенинга и эндинга");
  el.innerHTML = (sheet ? GRIP : "") + (fix.guest ? guestHtml(sheet) : formHtml(fix, sheet));
  if (fix.guest) el.querySelector("a").href = account.loginHref();
  el.addEventListener("click", event => onClick(player, event));
  el.addEventListener("keydown", event => { if (event.key === "Escape") closeSkipFix(player); });
  place.appendChild(el);
  fix.el = el;
  if (sheet) SheetDrag.bind(el, { close: () => closeSkipFix(player) });
  el.querySelector('[data-fix="now"], a')?.focus({ preventScroll: true });
}

/** Гостю: войти, чтобы поправить; в окне рядом — «Закрыть», лист закрывается смахиванием */
function guestHtml(sheet) {
  const text = '<p class="sp-fix__guest">Войдите, чтобы поправить</p>';
  return (sheet ? text : `<div class="sp-fix__top">${text}${CLOSE}</div>`)
    + `<a class="ed-btn ed-btn--primary${sheet ? "" : " ed-btn--sm"} sp-fix__save">Войти</a>`;
}

/** Строки окна по группам, в окне у первой — «Закрыть»; под ними — место для ошибки и «Сохранить» */
function formHtml(fix, sheet) {
  let html = "", group = "";
  for (const [g, edge, label] of fix.rows) {
    if (g !== group) {
      html += group || sheet ? `<div class="sp-fix__group">${GROUPS[g]}</div>`
        : `<div class="sp-fix__top"><span class="sp-fix__group">${GROUPS[g]}</span>${CLOSE}</div>`;
      group = g;
    }
    html += rowHtml(fix, edge, label, sheet);
  }
  const size = sheet ? "" : " ed-btn--sm", off = Object.keys(changes(fix)).length ? "" : " disabled";
  return `${html}<div class="sp-fix__note" role="alert"></div>`
    + `<button class="ed-btn ed-btn--primary${size} sp-fix__save" type="button" data-fix="save"${off}>`
    + "Сохранить</button>";
}

/** Строка края: подпись, время (взятое — выделено, рядом «вернуть»), «Сейчас» */
function rowHtml(fix, edge, label, sheet) {
  const value = fix.values[edge], fresh = value !== fix.initial[edge];
  const now = sheet ? "ed-btn ed-btn--secondary ed-btn--sm" : "sp-fix__now";
  return `<div class="sp-fix__row" data-edge="${edge}"><span class="sp-fix__label">${label}</span>`
    + `<span class="sp-fix__val${fresh ? " is-new" : ""}">${clock(value)}</span>${fresh ? BACK : "<span></span>"}`
    + `<button class="${now}" type="button" data-fix="now">Сейчас</button></div>`;
}

/** Поправленные края: взятые «Сейчас» и не возвращённые — край → секунды */
function changes(fix) {
  const out = {};
  for (const [, edge] of fix.rows) {
    if (fix.values[edge] != null && fix.values[edge] !== fix.initial[edge]) out[edge] = fix.values[edge];
  }
  return out;
}

/** Нажатия в окне: «Закрыть», «Сохранить», «Сейчас» (время плеера) и «вернуть» (прежнее) — строка рисуется заново */
function onClick(player, event) {
  const button = event.target.closest("button[data-fix]"), fix = player._skipFix;
  if (!button || !fix) return;
  const what = button.dataset.fix, row = button.closest("[data-edge]");
  if (what === "close") { closeSkipFix(player); return; }
  if (what === "save") { save(player, fix); return; }
  const edge = row.dataset.edge;
  fix.values[edge] = what === "now" ? Math.round((Number(player._lastTime) || 0) * 10) / 10 : fix.initial[edge];
  row.outerHTML = rowHtml(fix, edge, ROWS.find(r => r[1] === edge)[2], fix.el.classList.contains("sp-fix--sheet"));
  fix.el.querySelector('[data-fix="save"]').disabled = !Object.keys(changes(fix)).length;
  fix.el.querySelector(`[data-edge="${edge}"] [data-fix="now"]`)?.focus({ preventScroll: true });
}

/** «Сохранить»: опенинг — начало раньше конца, эндинг — во второй половине; POST /src/skip/fix. Успех — своя
 *  поправка сразу в ответ кадра (mine), окно закрыто, плашка; 401 — окно гостя; прочее — текст в окне */
async function save(player, fix) {
  const sent = changes(fix), answer = player._skipAnswer, d = Number(player._duration) || 0;
  const note = fix.el.querySelector(".sp-fix__note"), button = fix.el.querySelector('[data-fix="save"]');
  const { op_start: start, op_end: end } = fix.values;
  const opBad = ("op_start" in sent || "op_end" in sent) && start != null && end != null && start >= end;
  const wrong = opBad ? "Начало опенинга — раньше конца." : sent.ed_start < d / 2 ? "Эндинг — во второй половине." : "";
  if (!answer || !Object.keys(sent).length) return;
  if (wrong) { note.textContent = wrong; return; }
  button.disabled = true;
  note.textContent = "";
  try {
    await fetchJson(`${BACKEND}/src/skip/fix`, { method: "POST", credentials: "include", timeout: 10000,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: answer.key, episode: answer.episode, d, ...sent }) });
  } catch (err) {
    if (player._skipFix !== fix) return;
    if (err.status === 401) { fix.guest = true; render(player); return; }
    button.disabled = false;
    note.textContent = ERRORS[err.status] || "Не удалось сохранить. Попробуйте ещё раз.";
    return;
  }
  if (player._skipAnswer === answer) answer.mine = { ...(answer.mine || {}), ...sent };
  if (player._skipFix === fix) closeSkipFix(player);
  player._flashPlayerNotice("Поправка сохранена");
}
