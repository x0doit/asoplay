/*
 * Слой аккаунта: вход, выход и переход к регистрации, личные разделы (избранное, история), окна «войдите» для гостя
 * и store — через него любая запись личных данных идёт либо запросом к серверу (вошедший), либо окном с просьбой
 * войти (гость). Новый прогресс гостя в localStorage не сохраняется; в этом браузере хранится только выбранная
 * гостем озвучка каждого тайтла. Код — в js/account/*: здесь только открытые имена для app.js и app/router.js
 * (import * as account) и подписки на события (account/events.js).
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import "./account/events.js";

export { setup } from "./account/session.js";
export { getSocialConfig, registerUrl, socialSiteUrl, socialSiteName } from "./account/context.js";
export { refresh, login } from "./account/auth.js";
export { maybeOfferLocalImport } from "./account/local-import.js";
export { logout, renderHeader } from "./account/header.js";
export { store } from "./account/store.js";
export { openGate, closeGate } from "./account/gate.js";
export { openVideoReport } from "./account/report.js";
export { viewLogin } from "./account/login-page.js";
export { LIST_LABELS } from "./account/lists-common.js";
export { viewMyFavorites, viewMyContinue, viewMyWatching, viewMyHistory } from "./account/continue.js";
export { confirmWithCountdown } from "./account/ui.js";
export { viewMyLists } from "./account/my-lists.js";
export { viewMySettings } from "./account/settings.js";
export { viewMyFriends } from "./account/friends-page.js";
export { renderTitleFriends } from "./account/title-friends.js";
export { viewProfile } from "./account/profile.js";

// Для чата серии (js/chat/episode-chat.js): «5 минут назад» словами соцсети и окно EDDAS
export { _ago as ago, _openDialog as openDialog } from "./account/ui.js";
