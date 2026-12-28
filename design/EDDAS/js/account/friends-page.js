/*
 * Страница «Друзья» (/my/friends): вход, разметка, состояние захода и подписки на события документа.
 * Карточка — в friends-view.js, загрузка — в friends-data.js, действия — в friends-actions.js.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, socialSiteUrl, socialSiteName, esc } from "./context.js";
import { _pageHead } from "./ui.js";
import { _applySocialPresence, _applyFriendPresence } from "./friend-items.js";
import { openGate } from "./gate.js";
import { _asLoginError } from "./login-page.js";
import { _paintFriends, _closeFriendMenus } from "./friends-view.js";
import { _loadFriends } from "./friends-data.js";
import { _onFriendsClick, _onSuggestClick } from "./friends-actions.js";

/** Страница «Друзья» (/my/friends) из GET /account/friends: вкладки «Все», «В сети», «Заявки»,
 *  «Исходящие», поиск, сбоку «Смотрят сейчас» и «Возможные друзья»; действия — /account/friends/….
 *  Гость — окно входа, без связи с соцсетью — «Войти через …»; строки — по av:presence и av:friendship */
export async function viewMyFriends() {
  ctx.setActive("my-friends");
  if (!ctx.state.user) { openGate("friends"); ctx.nav("/login?next=/my/friends", { replace: true }); return; }
  const site = socialSiteName();
  const outcome = new URLSearchParams(location.search).get("as");
  const notice = _asLoginError(outcome, site);
  // Сообщение о входе показываем один раз: после обновления страницы его не должно быть
  if (outcome) history.replaceState(null, "", "/my/friends");
  const searchUrl = `${socialSiteUrl()}/search`;
  ctx.outlet.innerHTML = `
    <div class="page friends-page">
      <div class="page__main">
        ${_pageHead("Друзья", "",
          `<a class="ed-btn ed-btn--secondary" href="${esc(searchUrl)}" target="_blank" rel="noopener"><i class="fas fa-user-plus" aria-hidden="true"></i>Найти друзей</a>`)}
        ${notice ? `<div class="ed-note ed-note--danger" role="alert"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div>${esc(notice)}</div></div>` : ""}
        <section class="ed-panel friends" id="avFriends">${ctx.loadingBlock("Загружаем друзей…")}</section>
      </div>
      <aside class="page__side page__side--sticky" id="avFriendsSide"></aside>
    </div>`;
  const box = ctx.outlet.querySelector("#avFriends");
  const side = ctx.outlet.querySelector("#avFriendsSide");
  // Состояние этого захода на страницу: части (friends-view, friends-data, friends-actions) читают и меняют его поля
  const view = {
    box, side, site, searchUrl,
    data: null,
    // Заявки грузятся, когда открывают их вкладку; после изменений дружбы — заново
    pending: { incoming: null, outgoing: null },
    suggestions: null,
    filter: "all",
    query: "",
    linked: true,
    noticeTimer: 0,
  };
  box.addEventListener("click", (e) => _onFriendsClick(view, e));
  side.addEventListener("click", (e) => _onSuggestClick(view, e));
  // Друг зашёл, вышел, начал или перестал смотреть — строка и «Смотрят сейчас» меняются сразу
  const onPresence = (e) => {
    if (view.data && _applyFriendPresence(view.data.items, e.detail)) _paintFriends(view);
  };
  const onSocialPresence = (e) => {
    if (view.data && _applySocialPresence(view.data.items, e.detail)) _paintFriends(view);
  };
  // Заявка, новый друг, отмена или удаление, друг сам удалил аккаунт — где бы это ни случилось, список и заявки
  // перечитываем
  const onFriendship = () => {
    if (!view.linked) return;
    view.suggestions = null;
    _loadFriends(view);
  };
  // Вкладка снова на экране: «был в сети … назад» — заново, без запроса (строки меняют кадры); открытое «⋯» не трогаем
  const onVisible = () => {
    if (view.data && document.visibilityState === "visible" && !box.querySelector(".friends__menu:not([hidden])")) {
      _paintFriends(view);
    }
  };
  // Связь вернулась после обрыва (av:resync): кадры за обрыв не дошли — список перечитывается
  const onResync = () => { if (view.linked) _loadFriends(view); };
  const onOutside = (e) => { if (!e.target.closest(".friends__menu-wrap")) _closeFriendMenus(view); };
  const onKey = (e) => { if (e.key === "Escape") _closeFriendMenus(view); };
  document.addEventListener("av:presence", onPresence);
  document.addEventListener("av:social-presence", onSocialPresence);
  document.addEventListener("av:friendship", onFriendship);
  document.addEventListener("av:friend-deleted", onFriendship);
  document.addEventListener("visibilitychange", onVisible);
  document.addEventListener("av:resync", onResync);
  document.addEventListener("pointerdown", onOutside);
  document.addEventListener("keydown", onKey);
  // Занимаем state.current до первого await: роутер снимает подписки при уходе со страницы
  ctx.state.current = {
    destroy: () => {
      clearTimeout(view.noticeTimer);
      document.removeEventListener("av:presence", onPresence);
      document.removeEventListener("av:social-presence", onSocialPresence);
      document.removeEventListener("av:friendship", onFriendship);
      document.removeEventListener("av:friend-deleted", onFriendship);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("av:resync", onResync);
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("keydown", onKey);
    },
  };
  await _loadFriends(view);
}
