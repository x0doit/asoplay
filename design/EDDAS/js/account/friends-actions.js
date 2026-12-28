/*
 * Действия на странице «Друзья»: принять, отклонить и отменить заявку, удалить из друзей, написать,
 * добавить из «Возможных друзей».
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { _fetchJson } from "./context.js";
import { confirmWithCountdown } from "./ui.js";
import { _fitMenu } from "./lists-common.js";
import { _openWriteDialog, _friendActionError } from "./friend-panels.js";
import { _friendsNotice, _paintFriends, _closeFriendMenus } from "./friends-view.js";
import { _loadRequests, _loadFriends } from "./friends-data.js";

/** Действие с дружбой: кнопка ждёт ответа, ошибка — заметкой; изменения у второго человека и списки
 *  приходят событием соцсети profile_friend (av:friendship) */
export async function _friendAct(view, button, method, path, done) {
  button.disabled = true;
  try {
    const result = await _fetchJson(path, { method });
    if (view.data && Number.isInteger(result?.friend_requests)) view.data.requests = { ...view.data.requests, incoming: result.friend_requests };
    done(result);
  } catch (exc) {
    _friendsNotice(view, _friendActionError(exc));
    button.disabled = false;
  }
}

/** Убирает заявку id из загруженной вкладки kind и уменьшает её число */
export function _dropRequest(view, kind, id) {
  const { pending } = view;
  const page = pending[kind];
  if (!page) return;
  page.items = page.items.filter(u => u.id !== id);
  page.total = Math.max(0, (page.total || 1) - 1);
  view.data.requests = { ...view.data.requests, [kind]: page.total };
}

/** Клик в карточке: вкладка, «Написать», «Принять», «Отклонить», «Отменить заявку», «Удалить из друзей»
 *  с подтверждением, «⋯» и пункт его меню */
export function _onFriendsClick(view, e) {
  const { site, pending } = view;
  const tab = e.target.closest("[data-filter]");
  if (tab && view.data) {
    view.filter = tab.dataset.filter;
    if ((view.filter === "incoming" || view.filter === "outgoing") && !pending[view.filter]) _loadRequests(view, view.filter);
    _paintFriends(view);
    return;
  }
  const write = e.target.closest("[data-friend-write]");
  if (write && view.data) {
    const f = view.data.items.find(x => x.id === Number(write.dataset.friendWrite));
    if (f) _openWriteDialog(f);
    return;
  }
  const accept = e.target.closest("[data-friend-accept]");
  if (accept) {
    const id = Number(accept.dataset.friendAccept);
    _friendAct(view, accept, "POST", `/account/friends/${id}/accept`, () => { _dropRequest(view, "incoming", id); _paintFriends(view); _loadFriends(view); });
    return;
  }
  const decline = e.target.closest("[data-friend-decline]");
  if (decline) {
    const id = Number(decline.dataset.friendDecline);
    _friendAct(view, decline, "POST", `/account/friends/${id}/decline`, () => { _dropRequest(view, "incoming", id); _paintFriends(view); });
    return;
  }
  const cancel = e.target.closest("[data-friend-cancel]");
  if (cancel) {
    const id = Number(cancel.dataset.friendCancel);
    _friendAct(view, cancel, "DELETE", `/account/friends/${id}`, () => { _dropRequest(view, "outgoing", id); _paintFriends(view); });
    return;
  }
  const remove = e.target.closest("[data-friend-remove]");
  if (remove && view.data) {
    _closeFriendMenus(view);
    const id = Number(remove.dataset.friendRemove);
    const f = view.data.items.find(x => x.id === id);
    confirmWithCountdown({
      title: "Удалить из друзей?",
      body: `${f?.name || "Этот человек"} пропадёт из друзей здесь и в ${site}.`,
      countdownSec: 2,
      yesLabel: "Удалить",
      onConfirm: async () => {
        try {
          await _fetchJson(`/account/friends/${id}`, { method: "DELETE" });
          view.data.items = view.data.items.filter(x => x.id !== id);
          _paintFriends(view);
        } catch (exc) {
          _friendsNotice(view, _friendActionError(exc));
        }
      },
    });
    return;
  }
  const more = e.target.closest("[data-friend-menu]");
  if (more) {
    const pop = more.parentElement.querySelector(".friends__menu");
    _closeFriendMenus(view, pop);
    pop.hidden = !pop.hidden;
    more.setAttribute("aria-expanded", String(!pop.hidden));
    if (!pop.hidden) { _fitMenu(pop); pop.querySelector(".ed-menu__item")?.focus({ preventScroll: true }); }
    return;
  }
  if (e.target.closest(".friends__menu .ed-menu__item")) _closeFriendMenus(view);
}

/** Клик «Добавить в друзья» в «Возможных друзьях»: заявка уходит, число исходящих растёт */
export function _onSuggestClick(view, e) {
  const { pending } = view;
  const add = e.target.closest("[data-friend-add]");
  if (!add) return;
  const id = Number(add.dataset.friendAdd);
  _friendAct(view, add, "POST", `/account/friends/${id}`, () => {
    const u = view.suggestions?.find(x => x.id === id);
    if (u) u.sent = true;
    pending.outgoing = null;
    view.data.requests = { ...view.data.requests, outgoing: (view.data.requests?.outgoing || 0) + 1 };
    _paintFriends(view);
  });
}
