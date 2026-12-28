/*
 * Слой аккаунта: вход, выход и переход к регистрации, личные разделы (избранное, история), окна «войдите» для гостя
 * и store — через него любая запись личных данных идёт либо запросом к серверу (вошедший), либо окном с просьбой
 * войти (гость). Новый прогресс гостя в localStorage не сохраняется; в этом браузере хранится только выбранная
 * гостем озвучка каждого тайтла. Код — в js/account/*: здесь только открытые имена для app.js и app/router.js
 * (import * as account) и подписки на события (account/events.js). Страницы и окна, что нужны не на каждой странице
 * (вход, списки, настройки, друзья, профиль, жалоба, «Поделиться», предложение импорта), — account/lazy-views.js:
 * их модули грузятся при первом вызове, одной волной.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import "./account/events.js";

export { setup, firstRequests } from "./account/session.js";
export { getSocialConfig, registerUrl, socialSiteUrl, socialSiteName } from "./account/context.js";
export { refresh, login, personalReady, personalPending } from "./account/auth.js";
export { logout, renderHeader } from "./account/header.js";
export { store } from "./account/store.js";
export { openGate, closeGate, loginHref } from "./account/gate.js";
export { LIST_LABELS } from "./account/lists-common.js";
export { confirmWithCountdown } from "./account/ui.js";
export { renderTitleFriends } from "./account/title-friends.js";
export {
  viewLogin, viewMyFavorites, viewMyContinue, viewMyLists, viewMySettings, viewMyFriends, viewProfile, openVideoReport,
  openRepost, maybeOfferLocalImport,
} from "./account/lazy-views.js";

// Для чата серии (js/chat/episode-chat.js): «5 минут назад» словами соцсети и окно EDDAS
export { _ago as ago, _openDialog as openDialog } from "./account/ui.js";
