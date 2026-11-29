/*
 * Живые списки: открытая страница со списками человека («Списки» или свой профиль) обновляется кадром
 * «lists» без экрана загрузки — onListUpdated копит изменения и отдаёт их виду на экране; свежие
 * счётчики и значки на вкладках. Вид на экране меняется только здесь — setLiveLists.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { _fetchJson } from "./context.js";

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
