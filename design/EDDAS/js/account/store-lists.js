/*
 * Методы store для списков и избранного: статус тайтла в списках и флаг избранного — сразу в ctx.state,
 * вошедшему ещё запросом к серверу, гостю — окно «войдите». Собирает их store.js.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson } from "./context.js";
import { openGate } from "./gate.js";

/** Методы store: списки и избранное */
export const storeLists = {
  /** Запись тайтла в ctx.state.lists (статус, избранное, название, постер) или null. */
  getListEntry(malId) {
    return ctx.state.lists?.[String(malId)] || null;
  },
  /** Статус тайтла в списках (watching, planned, …) из ctx.state.lists или null. */
  getListStatus(malId) {
    return ctx.state.lists?.[String(malId)]?.status || null;
  },
  /** Ставит статус тайтла в списках (пустой — снять; meta — {title, cover}): гость — openGate("lists")
   *  и null; иначе запись в store сразу, PUT /account/lists/{malId}/status, ответ сервера её заменяет.
   *  Возвращает запись; сбой — откат и null. */
  async setListStatus(malId, status, meta = {}) {
    if (!ctx.state.user) { openGate("lists"); return null; }
    const key = String(malId);
    const prev = ctx.state.lists?.[key] || null;
    const next = {
      status: status || null,
      status_source: "manual",
      is_favorite: prev?.is_favorite || false,
      title: meta.title || prev?.title || "",
      cover: meta.cover || prev?.cover || "",
      at: Date.now(),
    };
    ctx.state.lists = ctx.state.lists || {};
    ctx.state.lists[key] = next;
    try {
      const out = await _fetchJson(`/account/lists/${malId}/status`, {
        method: "PUT",
        body: {
          status: status || null,
          title: meta.title || "",
          poster_url: meta.cover || "",
        },
      });
      if (out && out.mal_id) {
        ctx.state.lists[key] = {
          status: out.status,
          status_source: out.status_source,
          is_favorite: !!out.is_favorite,
          title: out.title || next.title,
          cover: out.poster_url || next.cover,
          at: Date.parse(out.updated_at || "") || Date.now(),
        };
      }
      return ctx.state.lists[key];
    } catch (_) {
      if (prev) ctx.state.lists[key] = prev;
      else delete ctx.state.lists[key];
      return null;
    }
  },

  /** Тайтл в избранном: флаг is_favorite его записи в ctx.state.lists. */
  hasFavorite(malId) {
    return !!ctx.state.lists?.[String(malId)]?.is_favorite;
  },
  /** Переключает избранное тайтла через setFavorite и возвращает его ответ. */
  async toggleFavorite(malId, meta = {}) {
    const on = !this.hasFavorite(malId);
    return this.setFavorite(malId, on, meta);
  },
  /** Ставит (on) или снимает избранное: гость — openGate("favorites") и false; иначе сразу правит
   *  ctx.state.lists и favorites, PUT /account/lists/{malId}/favorite. Возвращает on; сбой — откат и !on. */
  async setFavorite(malId, on, meta = {}) {
    if (!ctx.state.user) { openGate("favorites"); return false; }
    const key = String(malId);
    const prev = ctx.state.lists?.[key] || null;
    ctx.state.lists = ctx.state.lists || {};
    ctx.state.lists[key] = {
      status: prev?.status || null,
      status_source: prev?.status_source || "manual",
      is_favorite: !!on,
      title: meta.title || prev?.title || "",
      cover: meta.cover || prev?.cover || "",
      at: Date.now(),
    };
    // Синхронизируем state.favorites (деривация для старого UI).
    if (on) ctx.state.favorites[key] = { at: Date.now(), title: meta.title || "", cover: meta.cover || "" };
    else delete ctx.state.favorites[key];
    try {
      await _fetchJson(`/account/lists/${malId}/favorite`, {
        method: "PUT",
        body: { is_favorite: !!on, title: meta.title || "", poster_url: meta.cover || "" },
      });
    } catch (_) {
      // откат
      if (prev) ctx.state.lists[key] = prev;
      else delete ctx.state.lists[key];
      if (on) delete ctx.state.favorites[key];
      else if (prev?.is_favorite) {
        ctx.state.favorites[key] = { at: prev.at, title: prev.title, cover: prev.cover };
      }
      return !on ? true : false;
    }
    return !!on;
  },
};
