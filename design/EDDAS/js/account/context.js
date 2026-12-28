/*
 * Общее для частей слоя аккаунта: помощники приложения (ctx — из setup), настройки входа (authConfig — из
 * /auth/config), экранирование HTML, запрос к серверу с JSON, адреса и название соцсети, способы входа из
 * панели и приватность по умолчанию. ctx и authConfig меняются только здесь — setContext и mergeAuthConfig.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as siteState from "../shared/site.js";

export let ctx = null;
export let authConfig = {
  register_url: "https://animesocial.online/register",
  social: {
    site_name: "AnimeSocial",
    site_url: "https://animesocial.online",
    register_url: "https://animesocial.online/register",
    login_url: "https://animesocial.online/login",
    fallbacks: { avatar: "https://animesocial.online/img/noava.png" },
  },
};

/** Помощники приложения из setup (app.js): ctx меняется только здесь */
export function setContext(hooks) {
  ctx = hooks;
}

/** Настройки входа из /auth/config поверх прежних: authConfig меняется только здесь */
export function mergeAuthConfig(cfg) {
  authConfig = { ...authConfig, ...cfg };
}

/** Вход через Anime Social: AsoPlay подключён к соцсети и вход не выключен в её панели */
export function _socialLogin() {
  return !!authConfig.as_login && siteState.login().social;
}

/** Настройки соцсети (authConfig.social): site_name, site_url, register_url, login_url, fallbacks;
 *  поверх значений по умолчанию — поля social из /auth/config (setup). */
export function getSocialConfig() { return authConfig.social; }

// hide_presence и show_watching — присутствие на AsoPlay (server/presence.py)
export const PRIVACY_DEFAULTS = { hide_lists: false, hide_activity: false, hide_presence: false, show_watching: false };

/** Запрос к бэкенду: ctx.backendUrl + path (http(s)-адрес — как есть), с cookie; объект body, кроме
 *  FormData, — в JSON. Ответ — JSON или текст по content-type; не 2xx — Error со status и retryAfter. */
export function _fetchJson(path, opts = {}) {
  const url = /^https?:/.test(path) ? path : (ctx.backendUrl + path);
  const init = { credentials: "include", ...opts };
  if (init.body && typeof init.body === "object" && !(init.body instanceof FormData)) {
    init.headers = { "content-type": "application/json", ...(init.headers || {}) };
    init.body = JSON.stringify(init.body);
  }
  return fetch(url, init).then(async r => {
    if (!r.ok) {
      const text = await r.text().catch(() => "");
      const err = new Error(`${r.status} ${text.slice(0, 200)}`);
      err.status = r.status;
      err.retryAfter = Number(r.headers.get("retry-after")) || 0;
      throw err;
    }
    const ct = r.headers.get("content-type") || "";
    return ct.includes("json") ? r.json() : r.text();
  });
}

/** Адрес регистрации: register_url соцсети, иначе authConfig.register_url. */
export function registerUrl() {
  return authConfig.social?.register_url || authConfig.register_url;
}

/** Адрес сайта соцсети (social.site_url); нет — пустая строка. */
export function socialSiteUrl() {
  return authConfig.social?.site_url || "";
}
/** Название соцсети для текстов (social.site_name), по умолчанию «AnimeSocial». */
export function socialSiteName() {
  return authConfig.social?.site_name || "AnimeSocial";
}

/** Текст для вставки в HTML: & < > " ' — сущностями; null и undefined — пустая строка */
export function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}
