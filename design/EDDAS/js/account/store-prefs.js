/*
 * Методы store для настроек и оценок: автосписки, приватность, оценки тайтлов, выбранная на тайтле и любимая
 * озвучка, автопереход на следующую серию. Собирает их store.js.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson } from "./context.js";
import { _rememberGuestDub } from "./personal.js";
import { openGate } from "./gate.js";

/** Методы store: настройки и оценки */
export const storePrefs = {

  /** Авто-добавление в «Смотрю» и «Просмотрено» (on): сразу в ctx.state.autoAddLists, вошедшему — ещё
   *  PUT /account/settings только с auto_add_lists: сервер меняет присланное, и вкладка, открытая до смены
   *  автоперехода в другой, его не вернёт; сбой молча пропускается. */
  async setAutoAddLists(on) {
    ctx.state.autoAddLists = !!on;
    if (!ctx.state.user) return;
    try {
      await _fetchJson("/account/settings", { method: "PUT", body: { auto_add_lists: !!on } });
    } catch (_) {}
  },

  /** Только вошедшему: сливает patch в ctx.state.privacy, а в PUT /account/privacy шлёт только patch: флаги, что
   *  сменили в другой вкладке, эта не вернёт; сбой молча пропускается, без отката. */
  async setPrivacy(patch) {
    if (!ctx.state.user) return;
    ctx.state.privacy = { ...ctx.state.privacy, ...patch };
    try {
      await _fetchJson("/account/privacy", { method: "PUT", body: { ...patch } });
    } catch (_) {}
  },

  /** Оценка тайтла malId из state.ratings числом; оценки нет — 0. */
  getRating(malId) { return Number(ctx.state.ratings[String(malId)] || 0); },
  /** Оценка score тайтла malId — сразу в state.ratings, затем PUT /account/ratings/{id}; при сбое
   *  оценка из state удаляется (прежняя не возвращается), но возврат всё равно score. Без оценки
   *  (0, пусто) — удаление из state и DELETE (сбой молча), возврат 0; гостю — окно входа «ratings» и 0. */
  async setRating(malId, score) {
    if (!ctx.state.user) { openGate("ratings"); return 0; }
    const key = String(malId);
    if (!score) {
      delete ctx.state.ratings[key];
      try { await _fetchJson(`/account/ratings/${malId}`, { method: "DELETE" }); } catch (_) {}
      return 0;
    }
    ctx.state.ratings[key] = score;
    try {
      await _fetchJson(`/account/ratings/${malId}`, { method: "PUT", body: { score } });
    } catch (_) { delete ctx.state.ratings[key]; }
    return score;
  },

  /** Ключ озвучки, выбранной на тайтле malId, из state.dubPrefs; не выбрана — null. */
  getDubPref(malId) { return ctx.state.dubPrefs[String(malId)] || null; },
  /** Ключ озвучки norm, выбранной на тайтле malId, — сразу в state.dubPrefs. Вошедшему — ещё
   *  PUT /account/dub-prefs/{id} (сбой молча), гостю — в этот браузер: av_guest_dubs, до 300 тайтлов. */
  async setDubPref(malId, norm) {
    const id = String(malId);
    ctx.state.dubPrefs[id] = norm;
    if (!ctx.state.user) { _rememberGuestDub(id, norm); return; }
    try {
      await _fetchJson(`/account/dub-prefs/${malId}`, { method: "PUT", body: { dub_norm: norm } });
    } catch (_) {}
  },

  /** Любимая озвучка из настроек — state.favoriteDub, без неё пусто. Пишет её setFavoriteDub ниже: сразу в состоянии,
   *  сбой сохранения — прежняя и исключение для строки настроек. */
  getFavoriteDub() { return ctx.state.favoriteDub || ""; },
  /** Любимая озвучка name — сразу в state.favoriteDub; вошедшему — ещё PUT /account/settings
   *  { favorite_dub }: сбой возвращает прежнее значение и пробрасывает исключение; гостю — только state. */
  async setFavoriteDub(name) {
    const before = ctx.state.favoriteDub || "";
    ctx.state.favoriteDub = name;
    if (!ctx.state.user) return;
    try {
      await _fetchJson("/account/settings", { method: "PUT", body: { favorite_dub: name } });
    } catch (err) {
      ctx.state.favoriteDub = before;
      throw err;
    }
  },

  /** Включён ли автопереход на следующую серию: state.autoNext как true или false. */
  getAutoNext() { return !!ctx.state.autoNext; },
  /** Автопереход на следующую серию (on) — сразу в state.autoNext; вошедшему — ещё
   *  PUT /account/settings { autonext } (сбой молча, state не откатывается). */
  async setAutoNext(on) {
    ctx.state.autoNext = !!on;
    if (!ctx.state.user) return;
    try { await _fetchJson("/account/settings", { method: "PUT", body: { autonext: !!on } }); }
    catch (_) {}
  },
};
