/*
 * Отложенная запись прогресса серий: PUT /account/progress по тайтлу через 8 с после последнего вызова и
 * отмена всех ждущих записей при выходе.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { _fetchJson } from "./context.js";

export const _progressQueues = new Map();

/** Отменить все ждущие PUT прогресса (_progressQueues): неотправленная позиция не уйдёт ни по
 *  таймеру, ни при закрытии вкладки. Вызывается при выходе (logout). */
export function _clearProgressQueues() {
  for (const q of _progressQueues.values()) clearTimeout(q.timer);
  _progressQueues.clear();
}

/** Отложенный PUT /account/progress/{id}: позиция ep, time, dur и название, постер, total из записи w
 *  уходят через 8 с после последнего вызова по тайтлу (прежний таймер снимается); сбой молча. Ждущий
 *  запрос — в _progressQueues: при закрытии вкладки beforeunload шлёт позицию из state.watch. */
export function _debouncedProgress(malId, ep, time, dur, w) {
  const key = String(malId);
  const prev = _progressQueues.get(key);
  if (prev) clearTimeout(prev.timer);
  const flush = async () => {
    _progressQueues.delete(key);
    try {
      await _fetchJson(`/account/progress/${malId}`, {
        method: "PUT",
        body: {
          episode_num: ep,
          seconds: time,
          duration: dur,
          title: w.title || "",
          poster_url: w.cover || "",
          episodes_total: w.total || 0,
        },
      });
    } catch (_) { /* network hiccup — we'll retry on next timeupdate */ }
  };
  _progressQueues.set(key, { timer: setTimeout(flush, 8000) });
}
