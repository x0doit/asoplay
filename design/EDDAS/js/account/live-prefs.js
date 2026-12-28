/*
 * Свои настройки, приватность и любимая озвучка — сразу во всех вкладках вошедшего. Источник — кадр «settings» по /ws
 * (сервер шлёт его после записи во все вкладки человека, и в ту, что сменила: core/functions/realtime.py,
 * account_changed) и перечитывание после обрыва связи: кадры за обрыв не дошли. Значения — в ctx.state так же, как при
 * входе (personal.js); галочка автоперехода под плеером — сразу, открытые «Настройки» и строка любимой озвучки — по
 * событию av:prefs-updated.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson, PRIVACY_DEFAULTS } from "./context.js";

/** Полные значения после записи — в ctx.state: settings {autonext, auto_add_lists, favorite_dub}, privacy — четыре
 *  флага; затем галочка #avAutoNext и событие av:prefs-updated. Гостю и пустому кадру — ничего. */
export function applyPrefs({ settings, privacy } = {}) {
  if (!ctx?.state.user || (!settings && !privacy)) return;
  if (settings) {
    ctx.state.autoNext = settings.autonext !== false;
    ctx.state.autoAddLists = !!settings.auto_add_lists;
    ctx.state.favoriteDub = settings.favorite_dub || "";
  }
  if (privacy) ctx.state.privacy = { ...PRIVACY_DEFAULTS, ...privacy };
  const autoNext = document.getElementById("avAutoNext");  // галочка под плеером (js/player/controls.js)
  if (autoNext) autoNext.checked = !!ctx.state.autoNext;
  document.dispatchEvent(new CustomEvent("av:prefs-updated"));
}

/** После обрыва связи: GET /account/settings и /account/privacy, дальше — как у кадра; не пришедшая часть не меняется. */
export async function rereadPrefs() {
  if (!ctx?.state.user) return;
  const [settings, privacy] = await Promise.all([
    _fetchJson("/account/settings").catch(() => null),
    _fetchJson("/account/privacy").catch(() => null),
  ]);
  applyPrefs({ settings, privacy });
}
