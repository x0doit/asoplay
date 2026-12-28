/*
 * Основа страниц: адрес сервера (BACKEND) и адреса Shikimori и /proxy/jikan, адрес картинки по правилам
 * js/shared/images.js, выборки $ и $$, экранирование HTML, список без повторов (uniq), страница пустого состояния или
 * ошибки и строка загрузки.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as images from "../shared/images.js";

// ---------- backend URL ----------
// When the page is served by FastAPI (same-origin, port 8787), fetches use
// relative paths. When running under Live Server on :5500 / :3000 / :8000,
// we point at localhost:8787 explicitly. A global override wins over both.
export const BACKEND = (() => {
  if (typeof window.AV_BACKEND === "string") return window.AV_BACKEND.replace(/\/+$/, "");
  const p = location.port;
  if (location.protocol === "file:") return "http://localhost:8787";
  if (p === "5500" || p === "3000" || p === "8000") return "http://localhost:8787";
  return "";  // same-origin
})();

export const SHIKI_ORIGIN = "https://shikimori.io";
export const JIKAN = () => `${BACKEND}/proxy/jikan`;

// Картинки чужих хостов: напрямую или через /proxy/img — по правилам js/shared/images.js
export const imgUrl = (u) => images.url(u);

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s = "") => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const uniq = a => [...new Set(a)];

// Empty, error and "not found" states share the EDDAS EmptyState: icon, title, one hint, actions.
const EMPTY_ICONS = {
  empty: "fa-regular fa-folder-open",
  confused: "fas fa-magnifying-glass",
  sad: "fas fa-triangle-exclamation",
};
/** Страница пустого состояния или ошибки (ed-empty): значок (свой, по коду 404 или по варианту), заголовок, текст —
 *  строка с «<» идёт как HTML, иначе экранируется, — строка «Код ошибки N», если задан code, и до двух кнопок-ссылок,
 *  основная и второстепенная */
export function errorPage(opts = {}) {
  const { code, title, message, action, secondary, variant = "sad", icon } = opts;
  const glyph = icon || (code === "404" ? "fas fa-compass" : EMPTY_ICONS[variant] || EMPTY_ICONS.sad);
  return `
    <div class="ed-empty err-page">
      <div class="ed-empty__icon"><i class="${glyph}" aria-hidden="true"></i></div>
      <h2 class="ed-empty__title">${esc(title || "")}</h2>
      ${message ? `<p class="ed-empty__text">${typeof message === "string" && message.includes("<") ? message : esc(message)}</p>` : ""}
      ${code ? `<p class="err-code">Код ошибки ${esc(String(code))}</p>` : ""}
      ${(action || secondary) ? `
        <div class="ed-empty__action">
          ${action ? `<a class="ed-btn ed-btn--primary" href="${esc(action.href)}">${esc(action.label)}</a>` : ""}
          ${secondary ? `<a class="ed-btn ed-btn--secondary" href="${esc(secondary.href)}">${esc(secondary.label)}</a>` : ""}
        </div>` : ""}
    </div>`;
}

/** Строка загрузки со спиннером и подписью text */
export function loadingBlock(text = "Загружаем…") {
  return `<div class="ed-loading"><span class="ed-spinner" aria-hidden="true"></span>${esc(text)}</div>`;
}
