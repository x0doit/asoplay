// -*- coding: utf-8 -*-
/*
 * Вход SPA. Метит вложенный показ (is-embedded, is-compact-frame), ставит роутер для nav (app/router.js), при
 * запуске переводит старый адрес «/#/путь» и вешает обработчики страницы. Затем boot: /health, /auth/config и
 * /auth/me уходят разом, а ответы принимаются по порядку — состояние сервера (/health, дальше — по живому
 * соединению), картинки, вход (js/account.js); потом первая страница (личное вошедшего ещё может идти: сетки
 * сразу, остальное ждёт его), после личного — живое соединение и «смотрит» для друзей, и перестройка открытого
 * тайтла по правкам панели Anime Social. Страницы и их помощники лежат в js/app/,
 * плеер — в js/player/, личное — в js/account.js с хранилищем на сервере: гостю вместо записи — окно входа.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "./account.js";
import * as images from "./shared/images.js";
import * as realtime from "./shared/realtime.js";
import * as site from "./shared/site.js";
import { BACKEND, imgUrl, $, errorPage, loadingBlock } from "./app/base.js";
import { state } from "./app/state.js";
import { api } from "./app/api.js";
import { makeCard, enrichWithShiki } from "./app/cards.js";
import { setActiveNav } from "./app/home.js";
import { router, _migrateHashOnBoot, bind } from "./app/router.js";
import { setRouter, nav } from "./app/route.js";
import { Player } from "./player/player.js";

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

// nav из app/route.js зовёт роутер (app/router.js) — ставим его до первого перехода
setRouter(router);

// ---------- backend status ----------
/** Принять состояние сервера — ответ /health (refreshBackend) или кадр живого соединения (av:status). ok — сервер
 *  на месте; без него плеер не ищет серии («Бэкенд не запущен»), карточки и карусель — без данных Shikimori,
 *  AniList — напрямую, а не через /proxy/anilist. sources — источники сервера для плеера, нет — пусто. Картинки с
 *  хостов, которые принимает /proxy/img (img_hosts), — через него, пока сервер на месте; списка нет — прежний.
 *  Решения панели Anime Social (site.apply) — плашка, скрытые и 18+ тайтлы, закреплённые в карусели главной,
 *  способы входа, порядок источников; чего нет в ответе — прежнее */
function applyBackendStatus({ ok, sources, cooling, site: panel }) {
  state.backendAvailable = ok;
  state.useProxy = ok;
  state.backendSources = sources || [];
  state.backendCooling = cooling || [];  // остывающие вернутся — плеер ждёт их (js/player/status-watch.js)
  // Картинки хостов каталога и панели — через /proxy/img, при ошибке — повтор напрямую (js/shared/images.js)
  images.configure({ backend: BACKEND, available: ok, imgHosts: panel?.img_hosts });
  // Плашка, скрытые и 18+ тайтлы, способы входа и порядок источников — из панели Anime Social
  site.apply(panel);
}

/** Спросить сервер один раз — /health, ответ ждём 1,5 с (api.pingBackend), — и принять ответ (applyBackendStatus).
 *  Не ответил — сервера нет: ok false, источников нет, решения панели прежние. Зовут boot (вместе с первыми
 *  запросами входа, account.firstRequests; этот ответ принимается раньше их) и av:link, когда соединение не
 *  поднялось третью попытку подряд */
async function refreshBackend() {
  applyBackendStatus(await api.pingBackend());
}

// ---------- init ----------
_migrateHashOnBoot();
bind();

(async function boot() {
  // /health, /auth/config и /auth/me — разом, а ответы — в прежнем порядке: состояние сервера, настройки входа,
  // вход (account.setup). Первая страница — после всех трёх. /health не ответил — вход проверяется, как и прежде
  const backend = refreshBackend();
  const first = account.firstRequests(BACKEND);
  await backend;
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
  }, first);
  router();
  // Дальше состояние сервера приходит по живому соединению, а не опросом /health раз в 30 секунд
  document.addEventListener("av:status", (e) => applyBackendStatus(e.detail));
  // Соединение не поднимается третью попытку подряд — один раз спрашиваем /health, жив ли сервер
  document.addEventListener("av:link", (e) => { if (!e.detail.up && e.detail.failures === 3) refreshBackend(); });
  // Живое соединение — после личного вошедшего (account.personalReady): живой кадр «personal» или «lists», пришедший
  // раньше полного снимка, затёрся бы им
  account.personalReady.then(() => realtime.start({ backendUrl: BACKEND, watching: presenceWatching }));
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

/** Что сейчас играет — для «смотрит» друзьям: { mal_id, title }, название — как в шапке страницы тайтла (Shikimori
 *  заменяет там английское на русское), иначе английское или исходное. null — гость, открыт не плеер или он убран,
 *  пауза или конец серии дольше 10 с (отметка _watchPaused, js/player/autonext.js), полторы минуты без сигнала
 *  плеера (кадр завис, нет сети). Зовёт realtime: при смене страницы, на первом сигнале плеера и первом после
 *  полутора минут тишины, на пуске после паузы и через 10 с паузы, на открытии соединения и раз в 15 с; пока не null,
 *  вкладка «на экране» и без действий человека */
function presenceWatching() {
  const p = state.current;
  if (!state.user || !(p instanceof Player) || p.destroyed || p._watchPaused
      || Date.now() - (p._lastPlaybackAt || 0) > 90_000) return null;
  // Название — как в шапке страницы: Shikimori заменяет там английское на русское
  const shown = document.querySelector("#avHeroTitle")?.textContent.trim();
  return { mal_id: p.malId, title: shown || p.anime?.title_english || p.anime?.title || "" };
}
