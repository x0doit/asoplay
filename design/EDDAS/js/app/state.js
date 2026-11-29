/*
 * Состояние приложения (state) и синхронные обёртки над хранилищем аккаунта (js/account.js): избранное, оценки,
 * озвучки и автопереход, история и позиции просмотра; окно с картинкой крупно (lightbox).
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";
import { imgUrl } from "./base.js";

// ---------- state ----------
export const state = {
  watch: {},          // populated from /account/history on login
  favorites: {},      // populated from /account/favorites on login
  ratings: {},        // populated from /account/ratings on login
  dubPrefs: {},       // populated from /account/dub-prefs on login
  autoNext: true,     // guests default ON; authed loaded from /account/settings
  backendAvailable: false,
  useProxy: false,
  backendSources: [],
  user: null,         // set by account.setup/refresh
  current: null,      // currently-mounted Player
  social: {           // AnimeSocial config — refilled by account.setup() from /auth/config
    site_name: "AnimeSocial",
    site_url: "https://animesocial.online",
    register_url: "https://animesocial.online/register",
  },
};

// ---------- personal store wrappers (delegate to account module) ----------
// Keeps the existing view code simple: favs.has(id), rating.set(id, v), etc.
// The heavy lifting — network round-trips, cache hydration, guest gates — all
// lives in /js/account.js. Here we keep a synchronous read surface over the
// local cache that account.js fills.
export const favs = {
  has: id => account.store.hasFavorite(id),
  toggle: (id, meta) => account.store.toggleFavorite(id, meta),
  list: () => Object.entries(state.favorites)
    .sort(([, a], [, b]) => (b.at || 0) - (a.at || 0))
    .map(([id, v]) => ({ ...v, mal_id: Number(id) })),
};
export const rating = {
  get: id => account.store.getRating(id),
  set: (id, value) => account.store.setRating(id, value),
};
export const prefs = {
  getDub: id => account.store.getDubPref(id),
  setDub: (id, norm) => account.store.setDubPref(id, norm),
  getFavoriteDub: () => account.store.getFavoriteDub(),
  setAutoNext: on => account.store.setAutoNext(on),
};
/** Позиция в серии ep — в хранилище аккаунта (account.store.saveProgress) */
export function saveProgress(id, ep, time, dur) { account.store.saveProgress(id, ep, time, dur); }
/** Пустая заглушка прежней синхронизации с Shikimori: название и обложку теперь пишут ensureWatchEntry и saveProgress */
function saveWatchMeta(id, title, cover) {
  // Kept as a no-op stub for Shiki sync — progress/title sync goes through
  // ensureWatchEntry + saveProgress now, so we don't need a separate writer.
  void id; void title; void cover;
}
/** Запись тайтла в истории просмотра — название, обложка, серия и всего серий — через хранилище аккаунта */
export function ensureWatchEntry(id, title, cover, ep, total) { account.store.ensureWatchEntry(id, title, cover, ep, total); }
/** Запись истории просмотра тайтла id из хранилища аккаунта */
export function getWatch(id) { return account.store.getWatch(id); }
/** Позиция в серии ep тайтла id из хранилища аккаунта */
export function getProgress(id, ep) { return account.store.getProgress(id, ep); }

// ---------- lightbox ----------
export const lightbox = {
  /** Картинка src крупно поверх страницы, прежнее окно закрывается; закрывают крестик, клик мимо картинки и Esc */
  open(src) {
    this.close();
    const wrap = document.createElement("div");
    wrap.className = "lb-overlay";
    wrap.innerHTML = `
      <button type="button" class="ed-iconbtn lb-close" aria-label="Закрыть" title="Закрыть"><i class="fas fa-xmark" aria-hidden="true"></i></button>
      <img class="lb-img" src="${imgUrl(src)}" alt="" />
    `;
    document.body.appendChild(wrap);
    wrap.addEventListener("click", e => {
      if (!e.target.closest(".lb-img") || e.target.closest(".lb-close")) this.close();
    });
    document.addEventListener("keydown", this._esc = e => { if (e.key === "Escape") this.close(); });
    requestAnimationFrame(() => wrap.classList.add("show"));
    this._el = wrap;
  },
  /** Окно с картинкой убирается, слушатель Esc снимается */
  close() {
    if (this._el) { this._el.remove(); this._el = null; }
    if (this._esc) { document.removeEventListener("keydown", this._esc); this._esc = null; }
  },
};
