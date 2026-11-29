/*
 * Загрузка страницы «Друзья»: список друзей, заявки вкладки и «Возможные друзья».
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { _fetchJson, esc } from "./context.js";
import { _asLoginUrl } from "./as-hint.js";
import { _friendsEmpty, _friendsFrame, _paintFriends } from "./friends-view.js";

/** Заявки вкладки kind (incoming или outgoing) из /account/friends/requests; сбой — пустая страница
 *  с прежним числом и пометкой failed. Число вкладки — из ответа */
export async function _loadRequests(view, kind) {
  const { box, pending } = view;
  try {
    pending[kind] = await _fetchJson(`/account/friends/requests?type=${kind}`);
  } catch (exc) {
    pending[kind] = { items: [], total: view.data?.requests?.[kind] || 0, failed: true };
  }
  if (view.data) view.data.requests = { ...view.data.requests, [kind]: pending[kind].total ?? pending[kind].items.length };
  if (box.isConnected && view.data) _paintFriends(view);
}

/** «Возможные друзья» из /account/friends/suggestions; сбой — пустой список */
export async function _loadSuggestions(view) {
  const { box } = view;
  try {
    view.suggestions = (await _fetchJson("/account/friends/suggestions")).items || [];
  } catch (_) {
    view.suggestions = [];
  }
  if (box.isConnected && view.data) _paintFriends(view);
}

/** Друзья из GET /account/friends. Сбой не стирает уже показанный список; без связи с соцсетью — «Войти
 *  через …»; новый список сбрасывает загруженные заявки и перерисовывает карточку */
export async function _loadFriends(view) {
  const { box, side, site, pending } = view;
  let fresh;
  try {
    fresh = await _fetchJson("/account/friends");
  } catch (_) {
    if (!box.isConnected) return;
    // Уже показанный список не стираем из-за одного сбоя обновления
    if (!view.data) box.innerHTML = _friendsEmpty("fas fa-user-group", "Не удалось загрузить друзей", `${site} не ответил. Обновите страницу чуть позже.`,
      `<a class="ed-btn ed-btn--primary" href="/my/friends">Повторить</a>`);
    return;
  }
  if (!box.isConnected) return;
  view.loadedAt = Date.now();
  if (!fresh.connected) {
    view.linked = false;
    view.data = null;
    side.innerHTML = "";
    box.innerHTML = _friendsEmpty("fas fa-user-group", `Друзья — из ${site}`,
      `Войдите через ${site}, чтобы видеть друзей: кто сейчас на AsoPlay, кто в сети и что смотрят.`,
      `<a class="ed-btn ed-btn--primary" href="${esc(_asLoginUrl("/my/friends"))}">Войти через ${esc(site)}</a>`);
    return;
  }
  if (!view.data) _friendsFrame(view);
  view.data = fresh;
  pending.incoming = pending.outgoing = null;
  if (view.filter === "incoming" || view.filter === "outgoing") _loadRequests(view, view.filter);
  if (view.suggestions === null) _loadSuggestions(view);
  _paintFriends(view);
}
