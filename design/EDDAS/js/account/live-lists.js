/*
 * Живые списки: записи из кадра «lists» и из перечитывания после обрыва связи — в store вкладки, а открытая страница
 * со списками человека («Списки» или свой профиль) обновляется без экрана загрузки — onListUpdated копит изменения и
 * отдаёт их виду на экране; свежие счётчики и значки на вкладках. Вид на экране меняется только здесь — setLiveLists.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson } from "./context.js";

/** Запись списка с сервера (как в /account/lists) — в store вкладки; пустые название и постер берутся из прежней */
export function _storeListEntry(entry, prev) {
  return {
    status: entry.status,
    status_source: entry.status_source,
    is_favorite: !!entry.is_favorite,
    title: entry.title || prev?.title || "",
    cover: entry.poster_url || prev?.cover || "",
    at: Date.parse(entry.updated_at || "") || Date.now(),
  };
}

/** Записи списков — в store и производный state.favorites; без статуса и не в избранном — записи больше нет («не
 *  смотрел» снял статус, который ставил сам, или тайтл убрали из списков). На каждую — av:list-updated: открытые
 *  страницы перекрашивают список так же, как после события плеера. Гостю — ничего */
function _applyEntries(items) {
  if (!ctx?.state.user) return;
  ctx.state.lists = ctx.state.lists || {};
  ctx.state.favorites = ctx.state.favorites || {};
  for (const entry of items || []) {
    if (!entry?.mal_id) continue;
    const key = String(entry.mal_id);
    if (!entry.status && !entry.is_favorite) delete ctx.state.lists[key];
    else ctx.state.lists[key] = _storeListEntry(entry, ctx.state.lists[key]);
    const v = ctx.state.lists[key];
    if (v?.is_favorite) ctx.state.favorites[key] = { at: v.at, title: v.title, cover: v.cover };
    else delete ctx.state.favorites[key];
    window.dispatchEvent(new CustomEvent("av:list-updated", {
      detail: { mal_id: Number(entry.mal_id), applied: [entry.status], entry: ctx.state.lists[key] || null },
    }));
  }
}

let _reading = null;  // перечитывание в пути: тайтлы из кадров «lists», пришедших за это время, — их запись свежее

/** Кадр «lists» (подписка — в events.js): записи — в store и на экран; пока идёт перечитывание, тайтлы запоминаются */
export function applyLists(items) {
  for (const entry of items || []) if (entry?.mal_id) _reading?.add(String(entry.mal_id));
  _applyEntries(items);
}

/** После обрыва связи кадры «lists» не дошли: GET /account/lists, как при входе, и разница со store тем же путём, что
 *  кадр: сменились статус, его источник или избранное — запись из ответа; записи в ответе нет — без статуса и не в
 *  избранном. Тайтлы кадров за время GET не берутся; ответ, когда уже идёт новое перечитывание, человек вышел или
 *  сменился, — тоже */
export async function rereadLists() {
  const uid = ctx?.state.user?.id;
  if (!uid) return;
  const fresh = _reading = new Set();
  const rows = await _fetchJson("/account/lists").catch(() => null);
  if (_reading !== fresh) return;
  _reading = null;
  if (!Array.isArray(rows) || ctx.state.user?.id !== uid) return;
  const old = ctx.state.lists || {}, seen = new Set(), items = [];
  for (const row of rows) {
    const key = String(row?.mal_id || ""), was = old[key];
    if (!Number(key)) continue;
    seen.add(key);
    if (fresh.has(key)) continue;
    if (!was || (was.status || null) !== (row.status || null)
      || (was.status_source || null) !== (row.status_source || null)
      || !!was.is_favorite !== !!row.is_favorite) items.push(row);
  }
  for (const key of Object.keys(old)) {
    if (!seen.has(key) && !fresh.has(key)) items.push({ mal_id: Number(key), status: null, is_favorite: false });
  }
  _applyEntries(items);
}

// Открытая страница со списками человека — «Списки» или свой профиль — обновляется на месте, когда запись списка
// меняется не её кнопками (кадр «lists»): счётчики и карточки, без экрана загрузки. Изменения за 50 мс — одной пачкой.
let _liveLists = null;      // { root, apply(changes) } — вид, который сейчас на экране
let _liveQueue = [];
let _liveTimer = 0;

/** Вид со списками, который сейчас на экране ({ root, apply(changes) }): его ставят «Списки» и свой профиль */
export function setLiveLists(view) {
  _liveLists = view;
}
/** Изменения списков из кадра «lists» (av:list-updated): копятся 50 мс и уходят виду на экране
 *  (apply); вид уже не в документе — забыт. Подписка — в events.js */
export const onListUpdated = (e) => {
  if (!_liveLists) return;
  _liveQueue.push(e.detail || {});
  clearTimeout(_liveTimer);
  _liveTimer = setTimeout(() => {
    const view = _liveLists, changes = _liveQueue;
    _liveQueue = [];
    if (!view?.root.isConnected) { if (view === _liveLists) _liveLists = null; return; }
    view.apply(changes);
  }, 50);
};

/** Свежие счётчики /account/lists/counts (тайтлов в каждом статусе и в избранном); сбой — null. */
export async function _freshListCounts() {
  try { return await _fetchJson("/account/lists/counts"); } catch (_) { return null; }
}

/** Счётчики на вкладках со статусами (data-status): нуль — без значка */
export function _paintTabCounts(tabsEl, counts) {
  tabsEl?.querySelectorAll("[data-status]").forEach(tab => {
    const n = counts[tab.dataset.status] || 0;
    let badge = tab.querySelector(".ed-tabs__count");
    if (!n) { badge?.remove(); return; }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "ed-tabs__count";
      tab.appendChild(badge);
    }
    badge.textContent = String(n);
  });
}
