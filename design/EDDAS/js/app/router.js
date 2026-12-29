/*
 * Роутер приложения: страница по адресу (router), старый адрес «/#/путь» при загрузке (_migrateHashOnBoot) и
 * обработчики страницы (bind) — Ctrl+K, каркас, «Наверх», «назад» и «вперёд» браузера, ссылки без перезагрузки.
 * Уборку каркаса при смене страницы (closeMobileMenu) получает bind, а зовёт роутер, — поэтому они в одном модуле.
 * Вход (app.js) ставит роутер для nav (setRouter) и при запуске зовёт _migrateHashOnBoot и bind.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";
import { setupNavigation } from "../shared/navigation.js";
import * as realtime from "../shared/realtime.js";
import { $, errorPage, loadingBlock } from "./base.js";
import { state } from "./state.js";
import { heroTimer } from "./hero.js";
import { viewHome } from "./home.js";
import { viewCatalog } from "./catalog.js";
import { viewRandom, viewGenre } from "./pager.js";
import { nextRoute, nav, onHistory, routeVersion } from "./route.js";
import { viewAnime } from "./anime-view.js";
import { SITE_PATH, viewSitePage } from "./site-page.js";
import { anchorClick } from "./anchor.js";

// ---------- router ----------
// Сетки и страницы сайта: адрес рисует сетку или текст сервера и личное вошедшего (шесть /account/*) не читает — ни
// импортов из account, ни store или state.* аккаунта. При первом входе страницы вошедший видит их сразу, а любой
// другой адрес, пока личное идёт (account.personalPending), ждёт его: иначе кнопки и звёзды мигнули бы
// «гость → свой». По адресу на строку
const GRIDS = [
  /^\/?$/,               // viewHome (app/home.js)
  /^\/top$/,             // viewCatalog (app/catalog.js)
  /^\/season$/,          // viewCatalog
  /^\/trending$/,        // viewCatalog
  /^\/movies$/,          // viewCatalog
  /^\/catalog$/,         // viewCatalog("search")
  /^\/filter$/,          // viewCatalog("search")
  /^\/search$/,          // viewCatalog("search")
  /^\/genre\/\d+\/.+$/,  // viewGenre (app/pager.js)
  SITE_PATH,             // viewSitePage (app/site-page.js): /about, /rules, /privacy, /copyright
];

/** Страница по адресу. Сначала уборка прежней: лист «Ещё» и поиск в шапке закрываются, в поле поиска — запрос из
 *  адреса /catalog или /search, иначе пусто (closeMobileMenu); номер перехода растёт (nextRoute); прежняя страница
 *  убирается (destroy у state.current: плеер тайтла, подписки страницы друзей), и друзьям сразу уходит, что больше
 *  не смотрит; карусель главной перестаёт листаться; прокрутка — наверх, без анимации; окно входа для гостя
 *  закрывается. Пока идёт личное вошедшего (первый вход страницы), адрес не из сеток (GRIDS) ждёт его под
 *  «Загружаем…» (тайтл с каркасом сервера — под каркасом), а ушли, пока ждали, — ничего. Затем путь: «/» — главная; /top, /season, /trending и /movies —
 *  каталог этого вида, /catalog,
 *  /filter и /search — поиск, все со строкой запроса; /random — случайный тайтл; /login — вход; /about, /rules,
 *  /privacy и /copyright — страницы сайта, их текст рисует сервер; старый /favorites
 *  ведёт на /my/favorites, а /watching, /history, /my/watching и /my/history — на /my/continue, заменой записи
 *  истории; разделы /my/: избранное, «Продолжить», списки (и список одного вида), настройки (и их раздел
 *  приватности), друзья; /@имя — профиль, /@имя/lists — он же, сразу у списков; /anime/{id} и /anime/{id}-{slug} —
 *  тайтл; /genre/{id}/{имя} — жанр (битое %-кодирование в имени — как есть, текстом); другой путь — «Страница не
 *  найдена» (notFound) */
export async function router() {
  closeMobileMenu();
  nextRoute();
  state.current?.destroy?.();
  state.current = null;
  // Ушли со страницы плеера — друзья сразу видят, что больше не смотрит
  realtime.refreshWatching();
  clearInterval(heroTimer);
  window.scrollTo({ top: 0, behavior: "instant" });
  account.closeGate();

  const path = location.pathname || "/";
  const query = location.search.slice(1);
  const params = new URLSearchParams(location.search);

  if (account.personalPending && !GRIDS.some((re) => re.test(path))) {
    // Каркас сервера этого тайтла (data-ssr) ждёт личное сам: «Загружаем…» его не стирает
    const id = path.match(/^\/anime\/(\d+)/)?.[1];
    if (!(id && $(`#outlet > [data-ssr="anime:${Number(id)}"]`))) $("#outlet").innerHTML = loadingBlock();
    const route = routeVersion;
    await account.personalReady;
    if (route !== routeVersion) return;
  }

  if (path === "/" || path === "") return viewHome();
  if (path === "/top") return viewCatalog("top", query);
  if (path === "/season") return viewCatalog("season", query);
  if (path === "/trending") return viewCatalog("trending", query);
  if (path === "/movies") return viewCatalog("movies", query);
  if (path === "/catalog" || path === "/filter" || path === "/search") return viewCatalog("search", query);
  if (path === "/random") return viewRandom();
  if (path === "/login") return account.viewLogin(params);
  if (SITE_PATH.test(path)) return viewSitePage(path.slice(1));

  // Старые URL → мягкий редирект на новые
  if (path === "/favorites") { nav("/my/favorites", { replace: true }); return; }
  if (path === "/watching" || path === "/my/watching") { nav("/my/continue", { replace: true }); return; }
  if (path === "/history"  || path === "/my/history")  { nav("/my/continue", { replace: true }); return; }

  if (path === "/my/favorites") return account.viewMyFavorites();
  if (path === "/my/continue")  return account.viewMyContinue();
  if (path === "/my/lists")     return account.viewMyLists();
  let m = path.match(/^\/my\/lists\/([a-z]+)\/?$/);
  if (m) return account.viewMyLists(m[1]);
  if (path === "/my/settings")          return account.viewMySettings();
  if (path === "/my/settings/privacy")  return account.viewMySettings("privacy");
  if (path === "/my/friends")           return account.viewMyFriends();

  // Публичный профиль: /@handle (alias или profile{id}); /@handle/lists — он же, сразу у списков
  m = path.match(/^\/@([a-zA-Z0-9_.-]+)(\/lists)?\/?$/);
  if (m) return account.viewProfile(m[1], { lists: !!m[2] });

  m = path.match(/^\/anime\/(\d+)(?:-[a-z0-9-]+)?\/?$/);
  if (m) return viewAnime(Number(m[1]));

  m = path.match(/^\/genre\/(\d+)\/(.+)$/);
  if (m) return viewGenre(Number(m[1]), _decodePart(m[2]));

  return notFound();
}

/** Путь, которого нет: «Страница не найдена» с кодом 404, как у оболочки, которую на такой адрес отдаёт сервер, —
 *  на главную и в каталог */
function notFound() {
  $("#outlet").innerHTML = errorPage({
    code: "404",
    title: "Страница не найдена",
    action: { href: "/", label: "На главную" },
    secondary: { href: "/catalog", label: "Каталог" },
  });
}

/** Часть пути текстом: decodeURIComponent, а битое %-кодирование (URIError, например «%E0%A4%A») — как есть, чтобы
 *  роутер не падал */
function _decodePart(part) {
  try { return decodeURIComponent(part); } catch (_) { return part; }
}

/** Старый адрес с решёткой, «/#/путь»: запись истории заменяется на путь из решётки и строку запроса адреса, без
 *  новой записи и без роутера — страницу нарисует его первый вызов в boot. Иначе ничего */
export function _migrateHashOnBoot() {
  if (location.hash && location.hash.startsWith("#/")) {
    const newPath = location.hash.slice(1) + location.search;
    history.replaceState(null, "", newPath);
  }
}

// ---------- events ----------
// Уборка каркаса при смене страницы (лист «Ещё», поиск в шапке): её отдаёт setupNavigation в bind, зовёт роутер
let closeMobileMenu = () => {};
/** Обработчики страницы — один раз при запуске. Ctrl+K (⌘K) — в поиск шапки, если он виден, иначе переход в
 *  каталог. Каркас — лист «Ещё», поиск в шапке, Esc, тема, ряды вбок (setupNavigation); его уборку при смене
 *  страницы получает closeMobileMenu, зовёт её роутер. «Наверх» виден, когда прокрутка больше 400 px и кнопка не
 *  лежит поверх открытого чата серии (заново — при прокрутке, смене размера и av:chat); нажатие — плавно наверх.
 *  «Назад» и «вперёд» — роутер, если сменился не только «#…» (onHistory). Ссылка на путь приложения (href с «/») —
 *  без перезагрузки (nav), «#/путь» — на путь, «#…» этой страницы — к разделу под шапкой (anchorClick); браузеру
 *  остаются внешние, mailto:, tel:, относительные, target=_blank и нажатия с Ctrl, ⌘, Shift или Alt */
export function bind() {
  document.addEventListener("keydown", e => {
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "k") return;
    e.preventDefault();
    const field = $("#appSearchInput");
    if (field && field.getClientRects().length) field.focus();
    else nav("/catalog");
  });

  closeMobileMenu = setupNavigation({ nav });

  const toTop = $("#toTop");
  // «Наверх» прячется, пока лежала бы поверх открытого чата серии: внизу чата «Войти» и отправка
  const overChat = () => {
    const chat = document.querySelector(".chat-panel:not([hidden])");
    if (!chat) return false;
    const a = chat.getBoundingClientRect(), b = toTop.getBoundingClientRect();
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  };
  const syncToTop = () => {
    if (toTop) toTop.classList.toggle("show", window.scrollY > 400 && !overChat());
  };
  window.addEventListener("scroll", syncToTop);
  window.addEventListener("resize", syncToTop);
  document.addEventListener("av:chat", syncToTop);
  toTop?.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));

  window.addEventListener("popstate", onHistory);

  // SPA link interceptor — intercept same-origin navigations except when the
  // link is external, has target=_blank, or the user is holding a modifier.
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (!a) return;
    const href = a.getAttribute("href") || "";
    if (!href) return;
    if (a.target === "_blank" || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (/^(https?:)?\/\//i.test(href) || href.startsWith("mailto:") || href.startsWith("tel:")) return;
    if (href.startsWith("#") && !href.startsWith("#/")) return anchorClick(e, href);
    let target = href;
    if (href.startsWith("#/")) target = href.slice(1);
    if (!target.startsWith("/")) return;
    e.preventDefault();
    nav(target);
  });
}
