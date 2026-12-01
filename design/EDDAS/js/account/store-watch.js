/*
 * Методы store для прогресса и истории просмотра: события прогресса плеера, позиции серий, отметки
 * просмотра и очистка истории. Собирает их store.js.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson } from "./context.js";
import { _storeListEntry } from "./live-lists.js";
import { _historyQualifiedProgress } from "./personal.js";
import { _progressQueues, _debouncedProgress } from "./progress.js";

/** Методы store: прогресс и история просмотра */
export const storeWatch = {

  /** Прогресс плеера в POST /account/lists/progress-event (гость — null): entry ответа — в store,
   *  при авто-правиле или новом статусе — событие av:list-updated; от 5 мин или 92% серии прогресс
   *  пишется и в ctx.state.watch. Возвращает ответ сервера, сбой — null. */
  async sendProgressEvent(payload) {
    if (!ctx.state.user) return null;
    try {
      const r = await _fetchJson("/account/lists/progress-event", {
        method: "POST", body: payload,
      });
      if (r && r.entry && r.entry.mal_id) {
        const key = String(r.entry.mal_id);
        ctx.state.lists = ctx.state.lists || {};
        const prev = ctx.state.lists[key];
        ctx.state.lists[key] = _storeListEntry(r.entry, prev);
        // Если сервер применил авто-правила (watching через 10 мин, completed
        // на последней серии, …) — бросаем событие, чтобы страница аниме могла
        // мгновенно перерисовать list-picker и отразить новый статус без
        // перезагрузки.
        const statusChanged = prev?.status !== r.entry.status;
        if ((r.applied && r.applied.length) || statusChanged) {
          window.dispatchEvent(new CustomEvent("av:list-updated", {
            detail: {
              mal_id: Number(r.entry.mal_id),
              applied: r.applied || [],
              entry: ctx.state.lists[key],
            },
          }));
        }
      }
      // Live-синхронизация state.watch: когда пользователь перевалил 5-мин
      // порог, сервер создаёт/обновляет aviev_watch_history — локальный state
      // должен увидеть это сразу, без рефреша. Раньше state.watch обновлялся
      // только при hydrate, и «Продолжить просмотр» показывал устаревшие данные.
      if (_historyQualifiedProgress(payload.seconds, payload.duration)) {
        ctx.state.watch = ctx.state.watch || {};
        const key = String(payload.mal_id);
        const prev = ctx.state.watch[key] || {};
        ctx.state.watch[key] = {
          ...prev,
          at: Date.now(),
          ep: payload.episode_num,
          time: payload.seconds,
          duration: payload.duration,
          total: payload.episodes_total || prev.total || 0,
          title: prev.title || payload.title || "",
          cover: prev.cover || payload.poster_url || "",
        };
      }
      return r;
    } catch (_) { return null; }
  },

  /** Запись истории просмотра тайтла malId из state.watch; записи нет — null. */
  getWatch(malId) { return ctx.state.watch[String(malId)] || null; },
  /** Запись state.watch тайтла malId, если она на той же серии ep (сравнение ===); иначе null. */
  getProgress(malId, ep) {
    const w = ctx.state.watch[String(malId)];
    return w && w.ep === ep ? w : null;
  },
  /** Завести или освежить запись тайтла malId в state.watch, без сервера: at — сейчас, серия — ep
   *  (иначе прежняя или 1); название, постер, позиция, длительность и total — прежние, если были,
   *  иначе title, cover, 0, 0 и total. Гостю — ничего; возврат — новая запись. */
  async ensureWatchEntry(malId, title, cover, ep, total = 0) {
    if (!ctx.state.user) return; // guests don't get account history
    const key = String(malId);
    const existing = ctx.state.watch[key];
    const ent = {
      at: Date.now(),
      ep: ep || (existing && existing.ep) || 1,
      title: (existing && existing.title) || title || "",
      cover: (existing && existing.cover) || cover || "",
      time: (existing && existing.time) || 0,
      duration: (existing && existing.duration) || 0,
      total: (existing && existing.total) || total || 0,
    };
    ctx.state.watch[key] = ent;
    return ent;
  },
  /** Позиция серии ep (time из dur) — сразу в запись state.watch тайтла malId, на сервер — через
   *  _debouncedProgress: PUT /account/progress/{id} после 8 с без новых вызовов. Гостю и без записи
   *  в state.watch (её заводит ensureWatchEntry) — ничего. */
  async saveProgress(malId, ep, time, dur) {
    if (!ctx.state.user) return;
    const key = String(malId);
    const w = ctx.state.watch[key];
    if (!w) return; // no entry = never confirmed as "watching" (10-sec guard elsewhere)
    const updated = { ...w, ep, time, duration: dur, at: Date.now() };
    ctx.state.watch[key] = updated;
    // Debounced: we only hit the network every ~8 s per title to keep the
    // server light, but we always carry the latest value in memory.
    _debouncedProgress(malId, ep, time, dur, updated);
  },
  /** Убрать тайтл malId из истории просмотра: сразу из state.watch, затем DELETE /account/history/{id}
   *  (сбой молча, state не откатывается). Гостю — ничего. */
  async removeWatch(malId) {
    if (!ctx.state.user) return;
    delete ctx.state.watch[String(malId)];
    try { await _fetchJson(`/account/history/${malId}`, { method: "DELETE" }); } catch (_) {}
  },
  /** Снять отметку просмотра с серии ep: ждущий PUT прогресса тайтла отменяется, затем
   *  DELETE /account/progress/{id}/{ep} (сбой — исключение); ответ переписывает state.watch, state.lists
   *  и state.favorites (нет записи — удаляет), шлёт av:list-updated; возврат — ответ, гостю — null. */
  async markEpisodeUnwatched(malId, ep) {
    if (!ctx.state.user) return null;
    const key = String(malId);
    const queued = _progressQueues.get(key);
    if (queued) {
      clearTimeout(queued.timer);
      _progressQueues.delete(key);
    }

    const r = await _fetchJson(`/account/progress/${malId}/${ep}`, { method: "DELETE" });
    if (r?.watch) {
      ctx.state.watch[key] = {
        at: Date.parse(r.watch.updated_at || "") || Date.now(),
        title: r.watch.title || "",
        cover: r.watch.poster_url || "",
        ep: r.watch.last_episode || 1,
        time: r.watch.episode_seconds || 0,
        duration: r.watch.episode_duration || 0,
        total: r.watch.episodes_total || 0,
      };
    } else {
      delete ctx.state.watch[key];
    }

    ctx.state.lists = ctx.state.lists || {};
    ctx.state.favorites = ctx.state.favorites || {};
    if (r?.entry) {
      const prev = ctx.state.lists[key] || {};
      ctx.state.lists[key] = {
        status: r.entry.status,
        status_source: r.entry.status_source,
        is_favorite: !!r.entry.is_favorite,
        title: r.entry.title || prev.title || "",
        cover: r.entry.poster_url || prev.cover || "",
        at: Date.parse(r.entry.updated_at || r.entry.added_at || "") || Date.now(),
      };
      if (r.entry.is_favorite) {
        ctx.state.favorites[key] = {
          at: ctx.state.lists[key].at,
          title: ctx.state.lists[key].title,
          cover: ctx.state.lists[key].cover,
        };
      } else {
        delete ctx.state.favorites[key];
      }
    } else {
      delete ctx.state.lists[key];
      delete ctx.state.favorites[key];
    }

    window.dispatchEvent(new CustomEvent("av:list-updated", {
      detail: { mal_id: Number(malId), action: "episode-unwatched", entry: r?.entry || null },
    }));
    return r;
  },
  /** Очистить всю историю просмотра: DELETE /account/history, при успехе state.watch пуст.
   *  Возврат — ответ сервера или { ok: true }; сбой (state не тронут) и гость — { ok: false }. */
  async clearAllHistory() {
    if (!ctx.state.user) return { ok: false };
    try {
      const r = await _fetchJson(`/account/history`, { method: "DELETE" });
      ctx.state.watch = {};
      return r || { ok: true };
    } catch (_) { return { ok: false }; }
  },
};
