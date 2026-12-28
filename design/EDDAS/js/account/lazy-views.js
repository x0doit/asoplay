/*
 * Страницы и окна аккаунта, что нужны не на каждой странице: вход, «Избранное» и «Продолжить», списки, настройки,
 * друзья, профиль, жалоба на видео, «Поделиться», предложение перенести списки гостя. account.js отдаёт их под
 * прежними именами, а модули с их частями грузятся при первом вызове — одной волной (js/shared/lazy.js); первая
 * пачка страницы без них.
 * Все прежние функции и так async: роутер (return account.viewX(…)) и вызывающие не меняются.
 * Страница: пока её модуль шёл, был другой переход (номер перехода, app/route.js) — поздний модуль не рисует;
 * не загрузился — просьба перезагрузить. Жалоба и «Поделиться» — по клику человека, так же; предложение импорта —
 * в фоне, молча.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { lazy } from "../shared/lazy.js";
import { routeVersion } from "../app/route.js";

const base = import.meta.url;

/** Страница name из модуля spec: модуль пришёл, а перехода с вызова не было — её функция с теми же аргументами. */
const page = (spec, load, name) => (...args) => {
  const at = routeVersion;
  return lazy(spec, base, load, { still: () => routeVersion === at }).then((m) => m?.[name](...args));
};

export const viewLogin = page("./login-page.js", () => import("./login-page.js"), "viewLogin");
export const viewMyFavorites = page("./continue.js", () => import("./continue.js"), "viewMyFavorites");
export const viewMyContinue = page("./continue.js", () => import("./continue.js"), "viewMyContinue");
export const viewMyLists = page("./my-lists.js", () => import("./my-lists.js"), "viewMyLists");
export const viewMySettings = page("./settings.js", () => import("./settings.js"), "viewMySettings");
export const viewMyFriends = page("./friends-page.js", () => import("./friends-page.js"), "viewMyFriends");
export const viewProfile = page("./profile.js", () => import("./profile.js"), "viewProfile");

/** Окно жалобы на видео — по клику человека (player/gates.js). */
export const openVideoReport = (report) =>
  lazy("./report.js", base, () => import("./report.js")).then((m) => m?.openVideoReport(report));

/** Окно «Поделиться» тайтлом или серией — по клику человека. */
export const openRepost = (what) =>
  lazy("./repost.js", base, () => import("./repost.js")).then((m) => m?.openRepost(what));

/** Предложение перенести списки гостя — в фоне после входа (auth.js): не загрузилось — молча. */
export const maybeOfferLocalImport = () =>
  lazy("./local-import.js", base, () => import("./local-import.js"), { background: true })
    .then((m) => m?.maybeOfferLocalImport());
