// -*- coding: utf-8 -*-
/*
 * AsoPlay — proprietary. (c) Chepela Daniel Maximovich (x0doit, https://crazydev.pro/).
 * All rights reserved. See /COPYRIGHT for full terms.
 *
 * SPA entry point and router. The public views and their helpers live in
 * /js/app/, the player in /js/player/. Personal sections (login,
 * favorites, history, watching, settings) live in /js/account.js and own
 * the server-backed store. Guests cannot read or write personal data;
 * any attempt to do so surfaces a guest-gate.
 */

import * as account from "./account.js";
import { setupNavigation } from "./shared/navigation.js";
import * as images from "./shared/images.js";
import * as realtime from "./shared/realtime.js";
import * as site from "./shared/site.js";
import { BACKEND, imgUrl, $, errorPage, loadingBlock } from "./app/base.js";
import { state } from "./app/state.js";
import { api } from "./app/api.js";
import { makeCard, enrichWithShiki } from "./app/cards.js";
import { heroTimer } from "./app/hero.js";
import { setActiveNav, viewHome } from "./app/home.js";
import { viewCatalog } from "./app/catalog.js";
import { viewRandom, viewGenre } from "./app/pager.js";
import { nextRoute, setRouter, nav } from "./app/route.js";
import { Player } from "./player/player.js";
import { viewAnime } from "./app/anime-view.js";

// Mark iframe embeds early enough for compact app-like layout rules.
(() => {
  const root = document.documentElement;
  const syncFrameMode = () => {
    let embedded = false;
    try { embedded = window.self !== window.top; }
    catch (_) { embedded = true; }
    root.classList.toggle("is-embedded", embedded);
    root.classList.toggle(
      "is-compact-frame",
      embedded && (window.innerWidth <= 1100 || window.innerHeight <= 760)
    );
  };
  syncFrameMode();
  window.addEventListener("resize", syncFrameMode, { passive: true });
})();

// nav из app/route.js зовёт роутер входа — ставим его до первого перехода
setRouter(router);

// ---------- router ----------
async function router() {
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

  if (path === "/" || path === "") return viewHome();
  if (path === "/top") return viewCatalog("top", query);
  if (path === "/season") return viewCatalog("season", query);
  if (path === "/trending") return viewCatalog("trending", query);
  if (path === "/movies") return viewCatalog("movies", query);
  if (path === "/catalog" || path === "/filter" || path === "/search") return viewCatalog("search", query);
  if (path === "/random") return viewRandom();
  if (path === "/login") return account.viewLogin(params);

  // Старые URL → мягкий редирект на новые
  if (path === "/favorites") { nav("/my/favorites"); return; }
  if (path === "/watching" || path === "/my/watching") { nav("/my/continue"); return; }
  if (path === "/history"  || path === "/my/history")  { nav("/my/continue"); return; }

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
  if (m) return viewGenre(Number(m[1]), decodeURIComponent(m[2]));

  return viewHome();
}

function _migrateHashOnBoot() {
  if (location.hash && location.hash.startsWith("#/")) {
    const newPath = location.hash.slice(1) + location.search;
    history.replaceState(null, "", newPath);
  }
}

// ---------- backend status ----------
function applyBackendStatus({ ok, sources, site: panel }) {
  state.backendAvailable = ok;
  state.useProxy = ok;
  state.backendSources = sources || [];
  // Картинки хостов каталога и панели — через /proxy/img, при ошибке — повтор напрямую (js/shared/images.js)
  images.configure({ backend: BACKEND, available: ok, imgHosts: panel?.img_hosts });
  // Плашка, скрытые и 18+ тайтлы, способы входа и порядок источников — из панели Anime Social
  site.apply(panel);
}

async function refreshBackend() {
  applyBackendStatus(await api.pingBackend());
}

// ---------- events ----------
let closeMobileMenu = () => {};
function bind() {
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

  window.addEventListener("popstate", () => router());

  // SPA link interceptor — intercept same-origin navigations except when the
  // link is external, has target=_blank, or the user is holding a modifier.
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (!a) return;
    const href = a.getAttribute("href") || "";
    if (!href) return;
    if (a.target === "_blank" || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (/^(https?:)?\/\//i.test(href) || href.startsWith("mailto:") || href.startsWith("tel:")) return;
    if (href.startsWith("#") && !href.startsWith("#/")) return;
    let target = href;
    if (href.startsWith("#/")) target = href.slice(1);
    if (!target.startsWith("/")) return;
    e.preventDefault();
    nav(target);
  });
}

// ---------- init ----------
_migrateHashOnBoot();
bind();

(async function boot() {
  await refreshBackend();
  images.install();  // до первой картинки на странице: не вышло через /proxy/img — повтор напрямую
  await account.setup({
    state,
    backendUrl: BACKEND,
    nav,
    // Вход закрыт (выход в другой вкладке, бан, удаление аккаунта): страница заново — уже как у гостя. Играющее видео
    // не прерываем, но своё прежнего входа на странице тайтла убираем сразу, а страницу перестраиваем, когда плеер
    // встанет (автопереход на следующую серию идёт без роутера — ждать перехода нельзя)
    rerender: () => {
      const p = state.current;
      if (!(p instanceof Player) || p.destroyed || Date.now() - (p._lastPlaybackAt || 0) > 90_000) { router(); return; }
      p.clearPersonal();
      const wait = setInterval(() => {
        if (state.current !== p || p.destroyed) { clearInterval(wait); return; }  // ушли со страницы — роутер уже был
        if (Date.now() - (p._lastPlaybackAt || 0) > 90_000) { clearInterval(wait); router(); }
      }, 15_000);
    },
    outlet: $("#outlet"),
    setActive: setActiveNav,
    errorPage,
    loadingBlock,
    makeCard,
    imgUrl,
    enrichWithShiki,
  });
  router();
  // Дальше состояние сервера приходит по живому соединению, а не опросом /health раз в 30 секунд
  document.addEventListener("av:status", (e) => applyBackendStatus(e.detail));
  // Соединение не поднимается третью попытку подряд — один раз спрашиваем /health, жив ли сервер
  document.addEventListener("av:link", (e) => { if (!e.detail.up && e.detail.failures === 3) refreshBackend(); });
  realtime.start({ backendUrl: BACKEND, watching: presenceWatching });
  // Тайтл, который сейчас открыт, скрыли или пометили 18+ в панели Anime Social — страница перестраивается сразу
  document.addEventListener("av:site", (e) => {
    const p = state.current;
    if (!(p instanceof Player) || p.destroyed) return;
    const { changed } = e.detail;
    const now = { hidden: site.isHidden(p.malId), adult: site.isAdult(p.malId) };
    const was = p._siteFlags || now;
    p._siteFlags = now;
    if ((changed.has("hidden") && now.hidden !== was.hidden) || (changed.has("adult") && now.adult !== was.adult)) router();
  });
})();

// Что сейчас играет — для «смотрит» друзьям. Полторы минуты без сигнала плеера (пауза) — уже не смотрит
function presenceWatching() {
  const p = state.current;
  if (!state.user || !(p instanceof Player) || p.destroyed || Date.now() - (p._lastPlaybackAt || 0) > 90_000) return null;
  // Название — как в шапке страницы: Shikimori заменяет там английское на русское
  const shown = document.querySelector("#avHeroTitle")?.textContent.trim();
  return { mal_id: p.malId, title: shown || p.anime?.title_english || p.anime?.title || "" };
}
