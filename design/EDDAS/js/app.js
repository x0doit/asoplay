// -*- coding: utf-8 -*-
/*
 * AsoPlay — proprietary. (c) Chepela Daniel Maximovich (x0doit, https://crazydev.pro/).
 * All rights reserved. See /COPYRIGHT for full terms.
 *
 * SPA entry point, router, the title page and the player. The other public
 * views and their helpers live in /js/app/. Personal sections (login,
 * favorites, history, watching, settings) live in /js/account.js and own
 * the server-backed store. Guests cannot read or write personal data;
 * any attempt to do so surfaces a guest-gate.
 */

import * as account from "./account.js";
import * as dubNames from "./shared/dub-names.js";
import { setupNavigation } from "./shared/navigation.js";
import { SheetDrag } from "./shared/sheet-drag.js";
import * as images from "./shared/images.js";
import * as realtime from "./shared/realtime.js";
import { EpisodeChat } from "./chat/episode-chat.js";
import { bindFrameReload } from "./player/frame-reload.js";
import { bindPlayerKeys } from "./player/keys.js";
import { ResumeButton, resumePoint } from "./player/resume.js";
import * as site from "./shared/site.js";
import { BACKEND, imgUrl, $, $$, esc, uniq, errorPage, loadingBlock } from "./app/base.js";
import { ruEpisodeTitle, isGenericEpisodeTitle, parseEpDurationMin, titleSimilarity } from "./app/text.js";
import { state, prefs, saveProgress, ensureWatchEntry, getWatch, getProgress } from "./app/state.js";
import { fetchJson, api } from "./app/api.js";
import { makeCard, enrichWithShiki, NON_ANIME_TYPES } from "./app/cards.js";
import { heroTimer } from "./app/hero.js";
import { setActiveNav, viewHome } from "./app/home.js";
import { viewCatalog } from "./app/catalog.js";
import { viewRandom, viewGenre } from "./app/pager.js";
import { renderAnimeShell } from "./app/anime-shell.js";
import {
  renderRatingStars, applyShiki, applyAnilist, renderCharacters, renderRecommendations,
} from "./app/anime-extras.js";
import { routeVersion, nextRoute, setRouter, nav } from "./app/route.js";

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

// ---------- anime detail ----------
/** Страница тайтла malId: строка загрузки; сведения Jikan, данные Shikimori и AniList, персонажи и похожие
 *  запрашиваются разом, элемент SSR #av-preload со страницы убирается (_consumeSSRPreload). Сведения не пришли:
 *  404 — «Этот идентификатор удалён в MyAnimeList», а если в адресе был slug — поиск по нему и предложение перейти
 *  на найденный тайтл (с русским названием Shikimori); иначе «Не удалось загрузить аниме» (с кодом 5xx, если он
 *  есть) и «Повторить». Пришли — каркас страницы (renderAnimeShell) и плеер с названиями тайтла (английским,
 *  исходным, японским) и синонимами: уборка каркаса — у плеера, флаги панели (скрыт, 18+), с которыми страница
 *  открылась, — чтобы правка в панели перестроила её сразу; плеер — текущий и запускается; блок друзей. Затем,
 *  пока плеер на странице: Shikimori — русские данные и новые названия плееру, AniList — баннер и описание,
 *  персонажи и похожие — в свои панели. Сменили страницу, пока ждали сведений, — ничего не рисует */
async function viewAnime(malId) {
  const route = routeVersion;
  setActiveNav(null);
  $("#outlet").innerHTML = loadingBlock("Загружаем аниме…");

  const preload = _consumeSSRPreload(malId);
  const jikanP = api.details(malId);
  const shikiP = api.shiki(malId).catch(() => null);
  const anilistP = api.anilistByMal(malId).catch(() => null);
  const charsP = api.characters(malId).catch(() => []);
  const recsP = api.recommendations(malId).catch(() => []);

  let a;
  try { a = await jikanP; }
  catch (e) {
    if (route !== routeVersion) return;
    const msg = String(e.message || "");
    if (msg.includes("404")) {
      // MAL ID может быть удалён (например, /anime/2 — обычный тестовый id,
      // у которого в MyAnimeList давно ничего нет). Если в URL был slug, пробуем
      // поиском подобрать реальный тайтл и предлагаем перейти на него.
      const slugMatch = /^\/anime\/(\d+)(?:-([a-z0-9-]+))?/.exec(location.pathname);
      const slug = slugMatch?.[2] || "";
      let suggest = null;
      if (slug) {
        const q = slug.replace(/-/g, " ").trim();
        if (q.length >= 2) {
          try {
            const rs = await api.search(q, 3);
            const best = (rs || []).find(x => x?.mal_id && x.mal_id !== malId);
            if (best) suggest = best;
          } catch (_) {}
        }
      }
      const ru = suggest ? (await api.shikiBatch([suggest.mal_id]).catch(() => ({})))?.[suggest.mal_id]?.russian : null;
      const suggestedTitle = ru || suggest?.title_english || suggest?.title || "";
      if (route !== routeVersion) return;
      $("#outlet").innerHTML = errorPage({
        code: "404",
        title: "Этот идентификатор удалён в MyAnimeList",
        message: suggest
          ? `Похоже, вы искали «${esc(suggestedTitle)}». Запись #${malId} в MyAnimeList больше не существует.`
          : `Запись с идентификатором ${malId} отсутствует в MyAnimeList — возможно, она была удалена или перенесена. Попробуйте поиск по названию.`,
        action: suggest
          ? { href: `/anime/${suggest.mal_id}/`, label: `Открыть «${suggestedTitle}»` }
          : { href: "/catalog", label: "Поиск по названию" },
        secondary: { href: "/", label: "На главную" },
        variant: "confused",
      });
    } else {
      const is5xx = /\b(5\d\d)\b/.test(msg);
      $("#outlet").innerHTML = errorPage({
        code: is5xx ? (msg.match(/\b(5\d\d)\b/) || [])[1] : "",
        title: "Не удалось загрузить аниме",
        message: is5xx
          ? "Не удалось получить данные MyAnimeList. Попробуйте повторить запрос чуть позже."
          : "Не удалось получить данные об аниме. Проверьте соединение и повторите попытку.",
        action: { href: `/anime/${malId}/`, label: "Повторить" },
        secondary: { href: "/", label: "На главную" },
      });
    }
    return;
  }

  if (route !== routeVersion) return;
  const poster = a.images?.jpg?.large_image_url || a.images?.jpg?.image_url || "";
  const titleEn = a.title_english || a.title;

  const shellCleanup = renderAnimeShell({ a, banner: poster, poster, titleMain: titleEn, titleOrig: "", synopsis: (a.synopsis || "").replace(/\[.*?\]/g, "").trim() });

  const initialTitles = uniq([
    titleEn, a.title, a.title_english, a.title_japanese,
    ...(a.title_synonyms || []),
  ]).filter(Boolean);
  const player = new Player({ malId, titles: initialTitles, anime: a });
  player._shellCleanup = shellCleanup;
  // С чем страница открылась — чтобы правка в панели Anime Social (скрыть, 18+) перестроила её сразу
  player._siteFlags = { hidden: site.isHidden(malId), adult: site.isAdult(malId) };
  state.current = player;
  player.init();
  account.renderTitleFriends(malId, () => !player.destroyed);

  shikiP.then(shiki => {
    if (!shiki || player.destroyed) return;
    applyShiki(malId, a, shiki);
    const newTitles = [shiki.russian, ...(shiki.synonyms || [])].filter(Boolean);
    if (newTitles.length) player.addTitles(newTitles);
  });

  anilistP.then(al => { if (al && !player.destroyed) applyAnilist(al); });
  charsP.then(chars => { if (!player.destroyed) renderCharacters(chars); });
  recsP.then(recs => { if (!player.destroyed) renderRecommendations(recs); });
}

/** Данные тайтла, вписанные сервером в страницу (#av-preload): разобранный элемент убирается со страницы; данные о
 *  тайтле expectedMalId — возврат, иначе null. Элемента нет — null; не разбирается — null, и он остаётся */
function _consumeSSRPreload(expectedMalId) {
  const el = document.querySelector("#av-preload");
  if (!el) return null;
  try {
    const data = JSON.parse(el.textContent || "null");
    el.remove();
    if (data && Number(data.mal_id) === Number(expectedMalId)) return data;
  } catch { /* ignore */ }
  return null;
}

// ---------- player ----------
// Порядок, в котором плеер перебирает источники: из панели Anime Social, а пока он не пришёл — прежний
const DEFAULT_SOURCE_ORDER = ["yummy_anime", "oldyummy", "animego", "yummy_anime_org",
                              "dreamcast", "anilibria", "anilibme", "sameband"];
/** Порядок, в котором плеер перебирает источники: из панели Anime Social (site.sourceOrder), а пока он не пришёл —
 *  прежний DEFAULT_SOURCE_ORDER */
function sourcePriority() {
  const order = site.sourceOrder();
  return order.length ? order : DEFAULT_SOURCE_ORDER;
}

// Player frames served from our own origin run sandboxed with no storage, so
// the page keeps the volume (and the volume keys a third-party player saves)
// and hands them to every new frame in its URL fragment.
const PLAYER_VOLUME_KEY = "av_player_volume";
const FRAME_STORAGE_KEY = "av_frame_storage";
const playerVolume = {
  /** Объект из localStorage по ключу key; пусто, массив, не объект или сбой — null */
  _read(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "null");
      return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch (_) { return null; }
  },
  /** Сохранённая громкость { volume, muted } — если volume число от 0 до 1, иначе null; muted — только при true */
  load() {
    const saved = this._read(PLAYER_VOLUME_KEY);
    const volume = saved?.volume;
    return typeof volume === "number" && volume >= 0 && volume <= 1
      ? { volume, muted: saved.muted === true } : null;
  },
  /** Сохранить громкость: принимает { volume, muted } нашего кадра и данные volume_change от Kodik (число или
   *  объект с volume). muted сохраняется, только если true. Громкость не число от 0 до 1 — ничего; сбой хранилища
   *  — молча */
  save(value) {
    const volume = typeof value === "number" ? value : value?.volume;
    if (typeof volume !== "number" || !(volume >= 0 && volume <= 1)) return;
    try { localStorage.setItem(PLAYER_VOLUME_KEY, JSON.stringify({ volume, muted: value?.muted === true })); }
    catch (_) {}
  },
  /** Хранилище стороннего кадра для хоста host — в localStorage страницы: до 6 записей, ключ до 100 знаков,
   *  значение — строка до 2048; записей не осталось — хост убирается. Хостов не больше 12, старые вон. Нет хоста
   *  или записи не объект — ничего; сбой хранилища — молча */
  rememberStorage(host, entries) {
    if (!host || !entries || typeof entries !== "object") return;
    const kept = {};
    for (const [key, value] of Object.entries(entries).slice(0, 6)) {
      if (key.length <= 100 && typeof value === "string" && value.length <= 2048) kept[key] = value;
    }
    const all = this._read(FRAME_STORAGE_KEY) || {};
    delete all[host];
    if (Object.keys(kept).length) all[host] = kept;
    const hosts = Object.keys(all);
    hosts.slice(0, Math.max(0, hosts.length - 12)).forEach(old => delete all[old]);
    try { localStorage.setItem(FRAME_STORAGE_KEY, JSON.stringify(all)); } catch (_) {}
  },
  /** Якорь адреса кадра #asoplay=…: сохранённая громкость, хранилище кадра для хоста host и extra — что ещё
   *  передать кадру: качество и скорость пересоздаваемого кадра (js/player/frame-reload.js) */
  fragment(host, extra = {}) {
    const stored = this._read(FRAME_STORAGE_KEY)?.[host];
    const handoff = { ...this.load(), storage: stored && typeof stored === "object" ? stored : {}, ...extra };
    return `#asoplay=${encodeURIComponent(JSON.stringify(handoff))}`;
  },
};

/** Плеер страницы тайтла: ищет тайтл у источников и строит список серий, выбирает и включает озвучку, держит кадр
 *  плеера (наш или сторонний) и разбирает его сообщения — время, конец серии, громкость, снимок, меню, перемотку;
 *  пишет прогресс и досмотр, ведёт автопереход, «Продолжить» и чат серии; показывает окна «Скоро», «Видео
 *  недоступно» и «Видео пока не найдено». Создаёт его viewAnime, запускает init, убирает destroy */
class Player {
  /** Плеер тайтла malId: titles — названия для поиска источников, anime — сведения Jikan. Сначала источников,
   *  серий, озвучек и кадра нет, серия 0; пересоздание кадра со свежими ссылками (js/player/frame-reload.js)
   *  подключается сразу, адрес нового кадра даёт _frameReloadUrl */
  constructor({ malId, titles, anime }) {
    this.malId = malId;
    this.titles = titles;
    this.anime = anime;
    this.sources = {};
    this.episodes = [];
    this.currentEp = 0;
    this.art = null;
    this.destroyed = false;
    this.currentDubs = [];
    this.currentDubIdx = 0;
    // Dub carried to the next episode: the viewer's pick, else the first automatic choice.
    this._sessionDubKey = null;
    this._dubsCache = new Map();
    this._reqId = 0;
    this._activeSource = null;
    this._iframeEl = null;
    this._frameHost = "";
    this._frameIsKodik = false;
    this._playing = false;  // видео в плеере играет (сигналы play и pause) — для правила ↑ и ↓ со страницы
    // Кадр просит пересоздать его со свежими ссылками (js/player/frame-reload.js)
    this._frameReload = bindFrameReload(this, { frameUrl: (src, extra) => this._frameReloadUrl(src, extra) });
    this._kodikVolumeSent = false;
    this._chat = null;
    this._seekKind = null;
    this._playerContextMenuEl = null;
    this._onPlayerContextMenu = null;
    this._onPlayerMenuOutside = null;
    this._onPlayerMenuKeydown = null;
  }

  /** Ключ sessionStorage, где вкладка помнит серию этого тайтла: av:tab-episode:{malId} */
  _tabEpisodeKey() {
    return `av:tab-episode:${this.malId}`;
  }

  /** Номер серии, которую эта вкладка смотрела на тайтле, из sessionStorage. Записи нет — 0; номер пустой или
   *  запись старше 12 часов — запись удаляется и 0; сбой хранилища или разбора — 0 */
  _readTabEpisodeNum() {
    try {
      const raw = sessionStorage.getItem(this._tabEpisodeKey());
      if (!raw) return 0;
      const data = JSON.parse(raw);
      const ep = Number(data?.ep || 0);
      const at = Number(data?.at || 0);
      if (!ep || (at && Date.now() - at > 12 * 60 * 60 * 1000)) {
        sessionStorage.removeItem(this._tabEpisodeKey());
        return 0;
      }
      return ep;
    } catch (_) {
      return 0;
    }
  }

  /** Запомнить во вкладке серию epNum тайтла (sessionStorage, с отметкой времени); пустой номер — ничего, сбой
   *  хранилища — молча */
  _rememberTabEpisode(epNum) {
    try {
      const ep = Number(epNum || 0);
      if (!ep) return;
      sessionStorage.setItem(this._tabEpisodeKey(), JSON.stringify({ ep, at: Date.now() }));
    } catch (_) {}
  }

  /** Имя озвучки в общем виде для сравнения — dubNames.normDubName */
  _normDubName(name) {
    return dubNames.normDubName(name);
  }

  /** Субтитры ли это, а не озвучка: в подписи dub.label есть «субтитры» */
  _isSubDub(dub) {
    return /субтитры/i.test(dub?.label || "");
  }

  /** Ключ озвучки для запоминания: общий вид имени, у субтитров — с приставкой sub:, не длиннее 128 знаков.
   *  Озвучка и субтитры одной команды зовутся одинаково — приставка их разводит; ключи, сохранённые до разделения,
   *  без приставки и значат озвучку */
  _dubKey(dub) {
    const name = this._normDubName(dub?.label);
    return (this._isSubDub(dub) ? `sub:${name}` : name).slice(0, 128);
  }

  /** Какую озвучку из dubs включить, номер в списке: сначала нужная — выбранная в этой вкладке, иначе сохранённая
   *  для тайтла; затем любимая из настроек; иначе первая озвучка, а субтитры — только если озвучек нет. Если во
   *  вкладке выбора ещё не было, запоминает нужную или выбранную: она переходит на следующие серии */
  _pickDubIndex(dubs) {
    const wanted = this._sessionDubKey || prefs.getDub(this.malId);
    let idx = wanted ? dubs.findIndex(d => this._dubKey(d) === wanted) : -1;
    if (idx < 0) idx = dubNames.favoriteIndex(dubs, prefs.getFavoriteDub());
    if (idx < 0) idx = Math.max(0, dubs.findIndex(d => !this._isSubDub(d)));
    if (!this._sessionDubKey) this._sessionDubKey = wanted || this._dubKey(dubs[idx]);
    return idx;
  }

  /** Добавить названия для поиска источников, без повторов и пустых. Плеер за окном (_gated) или новых названий
   *  нет — ничего. Источники уже есть: если у серий активного источника есть безымянные — заново его ключи
   *  (_refreshActiveSourceKeys, сбой молча); источников нет — поиск заново (rediscover) */
  async addTitles(newTitles) {
    if (this._gated) return;
    const before = this.titles.length;
    this.titles = uniq([...this.titles, ...newTitles]).filter(Boolean);
    if (this.titles.length === before) return;
    if (Object.keys(this.sources).length) {
      if (this._activeSource && this._episodeTitlesNeedRefresh()) {
        const reqId = this._reqId;
        this._refreshActiveSourceKeys(reqId).catch(() => null);
      }
      return;
    }
    this.rediscover();
  }

  /** Есть ли среди серий безымянные (isGenericEpisodeTitle) — тогда новые названия могут дать им имена */
  _episodeTitlesNeedRefresh() {
    return (this.episodes || []).some(e => isGenericEpisodeTitle(e.name));
  }

  /** Название текущей серии — в строку серии над плеером (#avEpInfo .sp-ep-title), если она есть */
  _syncCurrentEpisodeTitle() {
    const ep = this.episodes?.[this.currentEp];
    const el = $("#avEpInfo .sp-ep-title");
    if (ep && el) el.textContent = ep.name;
  }

  /** Поиск источников заново (discoverWithFallback) — его зовёт addTitles, пока источников нет; прежний поиск, в
   *  том числе из init, этим вытесняется (_discoverySeq). Кэш озвучек сбрасывается, найденный источник рисуется.
   *  Плеер за окном (_gated) или прежний rediscover ещё идёт (_red ставит только он) — ничего; ушли со страницы —
   *  без рисования */
  async rediscover() {
    if (this._gated || this._red) return; this._red = true;
    try {
      await this.discoverWithFallback();
      if (this.destroyed) return;
      this._dubsCache.clear();
      this._renderFoundSource();
    } finally { this._red = false; }
  }
  /** Запуск плеера: строка «Ищем аниме…» и кнопка «Не работает». Тайтл скрыт в панели по жалобе — renderTakedown;
   *  сервер недоступен — «Бэкенд не запущен»; клип или промо-ролик — своё окно, и поиск закрыт (_gated). По Jikan
   *  ещё не вышел (статус «not yet aired») — renderComingSoon, и поиск не идёт: дата выхода впереди — с отсчётом,
   *  даты нет или она прошла — без даты. Иначе поиск источников (discoverWithFallback). Готовый источник
   *  (_adoptAnyReadySource) или найденный (_renderFoundSource) берётся после поиска, затем 25 раз через 200 мс,
   *  потом пока идёт поиск заново (_red) и после второго поиска. Ничего: источник узнал тайтл (оценка не ниже 1),
   *  а серий не дал (_matchedNoEps) — «Скоро» без даты, иначе renderUnavailable. Ушли со страницы — остановка */
  async init() {
    this.status("Ищем аниме…");
    this._bindReport();
    // Скрыт в панели Anime Social по жалобе правообладателя: страница есть, видео нет
    if (site.isHidden(this.malId)) { this.renderTakedown(); return; }
    if (!state.backendAvailable) { this.renderUnavailable("Бэкенд не запущен"); return; }
    if (this._isNonAnime()) {
      // Late titles must not start a search behind this banner.
      this._gated = true;
      this.renderUnavailable("Это клип или промо-ролик",
        "Плеер показывает сериалы, фильмы и спешлы. Если вы хотите посмотреть конкретно этот ролик, воспользуйтесь поиском.");
      return;
    }
    const releaseAt = this._nextAiringDate();
    if (releaseAt === "unknown" || (releaseAt instanceof Date && releaseAt > new Date())) {
      this.renderComingSoon(releaseAt);
      return;
    }
    await this.discoverWithFallback();
    if (this.destroyed) return;
    if (this._adoptAnyReadySource() || this._renderFoundSource()) return;

    for (let i = 0; i < 25; i++) {
      await new Promise(r => setTimeout(r, 200));
      if (this.destroyed) return;
      if (this._adoptAnyReadySource() || this._renderFoundSource()) return;
    }
    while (this._red) {
      await new Promise(r => setTimeout(r, 200));
      if (this.destroyed) return;
      if (this._adoptAnyReadySource() || this._renderFoundSource()) return;
    }
    await this.discoverWithFallback();
    if (this.destroyed) return;
    if (this._adoptAnyReadySource() || this._renderFoundSource()) return;
    if (this._matchedNoEps) { this.renderComingSoon("unknown"); return; }
    this.renderUnavailable();
  }

  /** Нарисовать найденный активный источник, один раз: серий у него нет — false, уже нарисован — true. Иначе
   *  строка статуса возвращается на место плашки «не найдено» (источник нашёлся позже), список серий
   *  (_buildEpisodeList), счётчик «N эп.», кнопки плеера и автопереход; затем прогресс с сервера
   *  (_fetchEpisodeProgress), список серий, «Продолжить» и серия для продолжения (_resumeIndex) — в плеер.
   *  Возвращает true */
  _renderFoundSource() {
    const srcData = this._activeSource ? this.sources[`backend:${this._activeSource}`] : null;
    if (!srcData?.episodes?.length) return false;
    if (this._rendered) return true;
    this._rendered = true;
    // A source found after "not found" (late titles) needs the status area back.
    const overlay = $("#avPlayerOverlay");
    if (overlay?.querySelector(".unavail")) overlay.innerHTML = `<span class="ed-spinner spinner" aria-hidden="true"></span><div id="avPlayerStatus"></div>`;
    this.episodes = this._buildEpisodeList(srcData.episodes);

    $("#avEpCount").textContent = `${this.episodes.length} эп.`;
    this._bindPlayerControls();
    this._setupAutoNext();
    // Перед первым рендером списка эпизодов подтягиваем серверный per-episode
    // прогресс — чтобы досмотренные серии подсветились корректно. Без этого
    // мы видим только последний эпизод как «watched», а предыдущие — нет.
    this._fetchEpisodeProgress().then(() => {
      if (this.destroyed) return;
      this.renderEpisodes();
      const idx = this._resumeIndex();
      this._offerResume(idx);
      this.playEpisode(idx);
    });
    return true;
  }

  /** Серии источника в виде плеера: номер, русское название (ruEpisodeTitle), превью, ключ (key и yummyKey) и
   *  источник _src; без номера и с повтором номера — вон; по возрастанию номера */
  _buildEpisodeList(rawEpisodes = []) {
    const seenNums = new Set();
    return rawEpisodes
      .map(e => {
        const num = Number(e.num) || 0;
        return {
          num,
          name: ruEpisodeTitle(e.name || e.title, num),
          preview: e.preview,
          key: e.key,
          yummyKey: e.key,
          _src: e._src,
        };
      })
      .filter(e => {
        if (!e.num || seenNums.has(e.num)) return false;
        seenNums.add(e.num);
        return true;
      })
      .sort((a, b) => a.num - b.num);
  }

  /** Просрочен ли ключ источника: ошибка со статусом 410 или с текстом «410» */
  _isStaleBackendKeyError(err) {
    return Number(err?.status) === 410 || String(err?.message || "") === "410";
  }

  /** Свежие ключи серий активного источника (discoverBackend с refresh). Нет источника, сбой, ответ устарел
   *  (сменился запрос reqId или источник, ушли со страницы), серий нет или текущей серии в новом списке нет —
   *  false. Иначе новый список серий с той же текущей серией, кэш озвучек сброшен, список перерисован с отметкой
   *  текущей, название серии обновлено; true */
  async _refreshActiveSourceKeys(reqId) {
    const src = this._activeSource;
    if (!src) return false;
    const currentNum = this.episodes[this.currentEp]?.num;
    try {
      if (!await this.discoverBackend(src, { refresh: true })) return false;
    } catch (_) {
      return false;
    }
    if (reqId !== this._reqId || this.destroyed || src !== this._activeSource) return false;
    const fresh = this.sources[`backend:${src}`]?.episodes;
    if (!fresh?.length) return false;

    const nextEpisodes = this._buildEpisodeList(fresh);
    const currentIdx = nextEpisodes.findIndex(e => e.num === currentNum);
    if (currentIdx < 0) return false;
    this.episodes = nextEpisodes;
    this.currentEp = currentIdx;
    this._dubsCache.clear();
    this.renderEpisodes();
    $$("#avEpisodesList .ep-row").forEach((b, idx) => b.classList.toggle("active", idx === this.currentEp));
    this._syncCurrentEpisodeTitle();
    return true;
  }

  /** Озвучки серии ep у источника src (api.backendSources по ключу серии): у каждой — подпись, ключ и источник.
   *  Нет ключа или источника — пусто; ответ на устаревший запрос (reqId) — пусто */
  async _loadEpisodeDubsFromSource(src, ep, reqId) {
    const epKey = ep?.yummyKey || ep?.key;
    if (!epKey || !src) return [];
    const list = await api.backendSources(epKey, src);
    if (reqId !== this._reqId) return [];
    return (list || []).map(s => ({ label: s.name, _sourceKey: s.key, _src: src }));
  }

  /** Озвучки серии ep — у её источника, иначе у активного. Ключ активного источника просрочен (410) и повтор
   *  разрешён (retryStale, по умолчанию да) — свежие ключи (_refreshActiveSourceKeys) и ещё одна попытка для
   *  текущей серии, уже без повтора; запрос за это время устарел — пусто. Освежить не вышло и прочие сбои —
   *  исключение */
  async _loadEpisodeDubs(ep, reqId, { retryStale = true } = {}) {
    const src = ep?._src || this._activeSource;
    try {
      return await this._loadEpisodeDubsFromSource(src, ep, reqId);
    } catch (err) {
      if (retryStale && src === this._activeSource && this._isStaleBackendKeyError(err)) {
        const refreshed = await this._refreshActiveSourceKeys(reqId);
        if (reqId !== this._reqId || this.destroyed) return [];
        if (!refreshed) throw err;
        const freshEp = this.episodes[this.currentEp];
        return this._loadEpisodeDubs(freshEp, reqId, { retryStale: false });
      }
      throw err;
    }
  }

  /** Озвучки текущей серии заново, с одним повтором при просроченном ключе: в кэш серии и в currentDubs.
   *  Устаревший запрос или пусто — null, иначе список; сбой загрузки — исключение, как у _loadEpisodeDubs */
  async _reloadCurrentEpisodeDubs(reqId) {
    const ep = this.episodes[this.currentEp];
    const dubs = await this._loadEpisodeDubs(ep, reqId, { retryStale: true });
    if (reqId !== this._reqId || !dubs.length) return null;
    this._dubsCache.set(ep.num, dubs);
    this.currentDubs = dubs;
    return dubs;
  }

  /** Свой плеер любимой озвучки (AniLibria, Dream Cast, Studio Band — dubNames.ownSource): его ищут первым, пока
   *  на тайтле нет озвучки, сохранённой вручную, и во вкладке её не выбирали; иначе пусто */
  _favoriteSource() {
    if (this._sessionDubKey || prefs.getDub(this.malId)) return "";
    return dubNames.ownSource(prefs.getFavoriteDub());
  }

  /** Порядок источников для поиска: общий (sourcePriority), но свой плеер любимой озвучки — первым
   *  (dubNames.sourceFirst) */
  _backendSourcePriority() {
    return dubNames.sourceFirst(sourcePriority(), this._favoriteSource());
  }

  /** Сделать src активным источником со списком серий episodes и текущей серией index: кэш озвучек сброшен,
   *  счётчик «N эп.», список серий с отметкой текущей, строка серии над плеером (номер и название), «Продолжить» и
   *  чат — на эту серию, «Предыдущая» и «Следующая» выключены на краях списка. Возвращает серию */
  _activateSourceForEpisode(src, episodes, index) {
    this._activeSource = src;
    this.episodes = episodes;
    this.currentEp = index;
    this._dubsCache.clear();
    $("#avEpCount").textContent = `${this.episodes.length} эп.`;
    this.renderEpisodes();
    $$("#avEpisodesList .ep-row").forEach((b, idx) => b.classList.toggle("active", idx === this.currentEp));
    const ep = this.episodes[this.currentEp];
    $("#avEpInfo").innerHTML = `<span class="sp-ep-num">${ep.num}</span><span class="sp-ep-title">${esc(ep.name)}</span>`;
    this._resume?.episode(Number(ep.num));
    this._chatEpisode(ep.num);
    const p = $("#avPrevEp"), n = $("#avNextEp");
    if (p) p.disabled = this.currentEp === 0;
    if (n) n.disabled = this.currentEp === this.episodes.length - 1;
    return ep;
  }

  /** Другой источник для серии episodeNum, по порядку _backendSourcePriority, кроме активного и тех, что сервер не
   *  отдаёт: серии ищутся (discoverBackend), если их ещё нет; нужны эта серия и хоть одна озвучка. Ключ просрочен
   *  (410) — источник ищется заново и ещё одна попытка. Нашёлся — он становится активным
   *  (_activateSourceForEpisode), озвучки — в кэш, возврат { ep, dubs }. Запрос устарел или ушли — null; сбой
   *  источника — в консоль и следующий; не подошёл ни один — последний сбой исключением, без сбоев — null */
  async _tryAlternativeSourceForEpisode(episodeNum, reqId) {
    const available = new Set(state.backendSources || []);
    let lastError = null;
    for (const src of this._backendSourcePriority()) {
      if (src === this._activeSource || !available.has(src)) continue;
      try {
        if (!this.sources[`backend:${src}`]?.episodes?.length) {
          await this.discoverBackend(src);
        }
        if (reqId !== this._reqId || this.destroyed) return null;
        const srcData = this.sources[`backend:${src}`];
        if (!srcData?.episodes?.length) continue;
        let episodes = this._buildEpisodeList(srcData.episodes);
        let index = episodes.findIndex(e => Number(e.num) === Number(episodeNum));
        if (index < 0) continue;
        let ep = episodes[index];
        let dubs = [];
        try {
          dubs = await this._loadEpisodeDubsFromSource(src, ep, reqId);
        } catch (err) {
          if (!this._isStaleBackendKeyError(err)) throw err;
          delete this.sources[`backend:${src}`];
          await this.discoverBackend(src);
          if (reqId !== this._reqId || this.destroyed) return null;
          const freshData = this.sources[`backend:${src}`];
          if (!freshData?.episodes?.length) continue;
          episodes = this._buildEpisodeList(freshData.episodes);
          index = episodes.findIndex(e => Number(e.num) === Number(episodeNum));
          if (index < 0) continue;
          ep = episodes[index];
          dubs = await this._loadEpisodeDubsFromSource(src, ep, reqId);
        }
        if (reqId !== this._reqId || this.destroyed) return null;
        if (!dubs.length) continue;
        const activeEp = this._activateSourceForEpisode(src, episodes, index);
        this._dubsCache.set(activeEp.num, dubs);
        return { ep: activeEp, dubs };
      } catch (err) {
        lastError = err;
        console.warn("episode source fallback skipped", src, err);
      }
    }
    if (lastError) throw lastError;
    return null;
  }

  /** Прогресс серий тайтла с сервера (GET /account/progress/{id}, 4 с) — в _epProgress: номер → дальняя точка,
   *  длительность и где остановился. Гостю — пусто; сбой — пусто, просто без подсветки */
  async _fetchEpisodeProgress() {
    this._epProgress = new Map();  // num → { seconds (дальняя точка), duration, last (где остановился) }
    if (!state.user) return;
    try {
      const list = await fetchJson(`${BACKEND}/account/progress/${this.malId}`,
                                   { timeout: 4000, credentials: "include" });
      for (const row of (list || [])) {
        this._epProgress.set(Number(row.episode_num), {
          seconds: Number(row.seconds || 0),
          duration: Number(row.duration || 0),
          last: Number(row.last_seconds ?? row.seconds ?? 0),
        });
      }
    } catch (_) { /* не критично — покраска просто не применится */ }
  }

  /** С какой серии начать, номер в списке. ?ep=N в адресе (ссылка ветки комментариев серии) — эта серия, и чат
   *  откроется сам; ?ep из адреса убирается. Иначе серия, которую смотрела эта вкладка. Иначе по истории:
   *  последняя серия досмотрена (92% или последние 90 секунд) — следующая, иначе та же, чтобы продолжить с места
   *  паузы; следующей нет — та же; истории нет или серии нет в списке — первая */
  _resumeIndex() {
    // ?ep=N — ссылка ветки комментариев серии (уведомление об ответе): эта серия и открытый чат
    const params = new URLSearchParams(location.search);
    const askedEp = Number(params.get("ep") || 0);
    if (askedEp) {
      params.delete("ep");
      history.replaceState(history.state, "", location.pathname + (params.size ? `?${params}` : "") + location.hash);
      const askedIdx = this.episodes.findIndex(e => Number(e.num) === askedEp);
      if (askedIdx >= 0) { this._openChatOnce = true; return askedIdx; }
    }
    const tabEp = this._readTabEpisodeNum();
    if (tabEp) {
      const tabIdx = this.episodes.findIndex(e => Number(e.num) === tabEp);
      if (tabIdx >= 0) return tabIdx;
    }

    const w = state.watch[String(this.malId)];
    if (!w || !w.ep) return 0;
    const finished = w.duration > 0
      && (w.time >= w.duration * 0.92 || w.time >= w.duration - 90);
    const targetNum = finished ? (w.ep + 1) : w.ep;
    let idx = this.episodes.findIndex(e => e.num === targetNum);
    if (idx < 0) idx = this.episodes.findIndex(e => e.num === w.ep);
    return idx >= 0 ? idx : 0;
  }

  /** Досмотрена ли серия по записи прогресса: длительность есть и точка (seconds, иначе time) — не меньше 92% или
   *  в последних 90 секундах */
  _progressDone(entry) {
    const seconds = Number(entry?.seconds ?? entry?.time ?? 0);
    const duration = Number(entry?.duration || 0);
    return duration > 0
      && (seconds >= duration * 0.92 || seconds >= Math.max(0, duration - 90));
  }

  /** Доля просмотра серии в процентах — точка (seconds, иначе time) от длительности, не больше 100; без
   *  длительности — 0 */
  _episodeProgressPct(entry) {
    const seconds = Number(entry?.seconds ?? entry?.time ?? 0);
    const duration = Number(entry?.duration || 0);
    return duration > 0 ? Math.min(100, (seconds / duration) * 100) : 0;
  }

  /** До какой серии включительно тайтл досмотрен: наибольший номер досмотренной серии по прогрессу (_epProgress,
   *  иначе хранилище аккаунта); по записи истории — её серия, если досмотрена, иначе предыдущая, если в её серии
   *  есть позиция. Ничего — 0 */
  _completedThroughEpisodeNum() {
    let completed = 0;
    for (const e of this.episodes || []) {
      const epNum = Number(e.num);
      const prog = this._epProgress?.get(epNum) || getProgress(this.malId, epNum);
      if (this._progressDone(prog)) completed = Math.max(completed, epNum);
    }

    const watch = getWatch(this.malId);
    const watchEp = Number(watch?.ep || 0);
    const watchSeconds = Number(watch?.seconds ?? watch?.time ?? 0);
    if (watchEp > 0) {
      if (this._progressDone(watch)) completed = Math.max(completed, watchEp);
      else if (watchSeconds > 0) completed = Math.max(completed, watchEp - 1);
    }

    return Math.max(0, completed);
  }

  /** Наибольший номер серии с позицией (seconds или time больше 0) — по прогрессу _epProgress, иначе по хранилищу
   *  аккаунта; ничего — 0 */
  _lastProgressEpisodeNum() {
    let latestTouched = 0;
    for (const e of this.episodes || []) {
      const epNum = Number(e.num);
      const prog = this._epProgress?.get(epNum) || getProgress(this.malId, epNum);
      const seconds = Number(prog?.seconds ?? prog?.time ?? 0);
      if (seconds > 0) latestTouched = Math.max(latestTouched, epNum);
    }
    return latestTouched;
  }

  /** Прогресс серий из строк сервера rows — заново в _epProgress: номер → точка и длительность; строки без номера
   *  пропускаются */
  _setEpisodeProgressRows(rows = []) {
    this._epProgress = new Map();
    for (const row of rows || []) {
      const epNum = Number(row.episode_num);
      if (!epNum) continue;
      this._epProgress.set(epNum, {
        seconds: Number(row.seconds || 0),
        duration: Number(row.duration || 0),
      });
    }
  }

  /** Прогресс в строке серии epNum списка серий: отметка «просмотрено» — больше 90% или серия не дальше
   *  досмотренных (_completedThroughEpisodeNum); полоска — от 0 до 95%, иначе убирается. Нет списка или строки —
   *  false, иначе true */
  _updateEpisodeRowProgress(epNum) {
    const list = $("#avEpisodesList");
    if (!list) return false;
    const row = $$(".ep-row", list).find(r => Number(r.dataset.num) === Number(epNum));
    if (!row) return false;
    const prog = this._epProgress?.get(Number(epNum)) || getProgress(this.malId, epNum);
    const pct = this._episodeProgressPct(prog);
    const completedThrough = this._completedThroughEpisodeNum();
    row.classList.toggle("watched", pct > 90 || Number(epNum) <= completedThrough);

    let bar = $(".ep-progress", row);
    if (pct > 0 && pct < 95) {
      if (!bar) {
        bar = document.createElement("div");
        bar.className = "ep-progress";
        bar.innerHTML = "<span></span>";
        row.appendChild(bar);
      }
      const fill = $("span", bar);
      if (fill) fill.style.width = `${pct}%`;
    } else if (bar) {
      bar.remove();
    }
    return true;
  }

  /** Новая точка серии epNum в _epProgress: точка и длительность только растут. Серия досмотрена — при каждой её
   *  точке, не только в момент досмотра, недосмотренные прежние серии отмечаются досмотренными, как в правиле
   *  сервера: досмотр N значит, что раньше тоже просмотрено. Список серий перерисовывается целиком (окно «Не
   *  просмотрено» закрывается), если серия только что стала досмотренной, отметилась хоть одна прежняя, у
   *  вошедшего сменилась последняя серия с позицией или с renderOnAnyChange (по умолчанию нет) точка изменилась;
   *  иначе — только изменённые строки. Пустой номер — false; возврат — перерисован ли список */
  _applyEpisodeProgress(epNum, seconds, duration, { renderOnAnyChange = false } = {}) {
    epNum = Number(epNum || 0);
    if (!epNum) return false;
    this._epProgress ??= new Map();
    const prevLastProgressEp = this._lastProgressEpisodeNum();
    const prevEntry = this._epProgress.get(epNum);
    const wasDone = this._progressDone(prevEntry);
    const nextEntry = {
      seconds: Math.max(Math.floor(Number(seconds) || 0), Number(prevEntry?.seconds || 0)),
      duration: Math.max(Math.floor(Number(duration) || 0), Number(prevEntry?.duration || 0)),
    };
    const changed = !prevEntry
      || nextEntry.seconds !== Number(prevEntry.seconds || 0)
      || nextEntry.duration !== Number(prevEntry.duration || 0);
    this._epProgress.set(epNum, nextEntry);

    const isDone = this._progressDone(nextEntry);
    let needsRender = !!(renderOnAnyChange && changed);
    if (isDone && !wasDone) needsRender = true;
    const dirtyRows = new Set();
    if (changed || isDone !== wasDone) dirtyRows.add(epNum);

    // Realtime mirror of the server rule: finishing episode N means earlier
    // episodes are treated as watched too, so skipping credits does not leave
    // the previous episode half-filled until the next page reload.
    if (isDone && epNum > 1) {
      const stampDuration = Math.max(nextEntry.duration, 1);
      for (let prev = 1; prev < epNum; prev++) {
        const pe = this._epProgress.get(prev);
        if (!this._progressDone(pe)) {
          this._epProgress.set(prev, { seconds: stampDuration, duration: stampDuration });
          dirtyRows.add(prev);
          needsRender = true;
        }
      }
    }

    const nextLastProgressEp = this._lastProgressEpisodeNum();
    if (state.user && nextLastProgressEp !== prevLastProgressEp) needsRender = true;
    if (needsRender) {
      this.closeEpisodeUnwatchConfirm();
      this.renderEpisodes();
      return true;
    }

    let updatedAllRows = true;
    for (const rowEp of dirtyRows) {
      if (!this._updateEpisodeRowProgress(rowEp)) updatedAllRows = false;
    }
    if (needsRender && !updatedAllRows) this.renderEpisodes();
    return needsRender;
  }

  /** Точка просмотра серии epNum — сюда сходятся сигналы всех плееров. Без номера или без позиции — ничего. Первый
   *  сигнал — «смотрит» для друзей (realtime.refreshWatching); вошедшему без записи в истории — запись тайтла
   *  (название, обложка, всего серий); позиция — в хранилище аккаунта и в прогресс списка (_applyEpisodeProgress,
   *  renderOnAnyChange — туда же). Вошедшему — событие прогресса на сервер не чаще раза в 30 с, с forceEvent —
   *  сразу */
  _recordProgressPoint(epNum, seconds, duration, { renderOnAnyChange = false, forceEvent = false } = {}) {
    if (!epNum || seconds <= 0) return;
    // Сюда сходятся сигналы всех плееров: по ним «смотрит» в присутствии на AsoPlay
    const firstSignal = !this._lastPlaybackAt;
    this._lastPlaybackAt = Date.now();
    if (firstSignal) realtime.refreshWatching();
    const title = this.anime._ru || this.anime.title_english || this.anime.title || "";
    const poster = this.anime.images?.jpg?.large_image_url || this.anime.images?.jpg?.image_url || "";
    const total = this.anime?.episodes || this.episodes.length || 0;
    if (state.user && !getWatch(this.malId)) {
      ensureWatchEntry(this.malId, title, poster, epNum, total);
    }
    saveProgress(this.malId, epNum, seconds, duration);
    this._applyEpisodeProgress(epNum, seconds, duration, { renderOnAnyChange });

    const now = Date.now();
    const lastSent = this._lastProgressSent || 0;
    if (state.user && (forceEvent || now - lastSent > 30000)) {
      this._lastProgressSent = now;
      account.store.sendProgressEvent({
        mal_id: this.malId,
        episode_num: epNum,
        seconds,
        duration,
        episodes_total: total,
        title,
        poster_url: poster,
      });
    }
  }

  /** Отметить текущую серию досмотренной. Длительность больше 30 с и позиция известны — только у конца (92% или
   *  последние 90 с), точка — до конца серии; иначе с allowEndedSignal (по умолчанию нет) и после сигнала плеера —
   *  по длительности плеера, а без неё — по длительности серии из сведений, если позиция была. Иначе и без номера
   *  серии — false. Повтор для той же серии — true без записи; запись — с перерисовкой списка и событием сразу;
   *  true */
  _recordCurrentEpisodeComplete({ allowEndedSignal = false } = {}) {
    const epNum = this.episodes[this.currentEp]?.num;
    if (!epNum) return false;
    const knownDur = Math.floor(Number(this._duration || 0));
    const knownTime = Math.floor(Number(this._lastTime || 0));
    let dur = knownDur;
    let secs = knownTime;

    if (knownDur > 30 && knownTime > 0) {
      const nearEnd = knownTime >= knownDur * 0.92 || knownTime >= Math.max(0, knownDur - 90);
      if (!nearEnd) return false;
      secs = Math.max(knownTime, knownDur);
    } else if (allowEndedSignal && this._sawPlaybackSignal) {
      const fallbackDur = Math.floor((parseEpDurationMin(this.anime?.duration) || 0) * 60);
      if (knownDur > 30) dur = knownDur;
      else if (knownTime > 0 && fallbackDur > 30) dur = fallbackDur;
      else return false;
      secs = dur;
    } else {
      return false;
    }

    if (this._lastCompleteSignalEp === epNum) return true;
    this._lastCompleteSignalEp = epNum;
    this._recordProgressPoint(epNum, secs, dur, {
      renderOnAnyChange: true,
      forceEvent: true,
    });
    return true;
  }

  /** Короткая плашка text поверх плеера (#artplayer) на 1,8 с — одна: новая заменяет прежнюю; danger (по умолчанию
   *  нет) — красная. Без плеера — ничего */
  _flashPlayerNotice(text, danger = false) {
    const c = $("#artplayer");
    if (!c) return;
    let note = c.querySelector(".player-shot-notice");
    if (!note) {
      note = document.createElement("div");
      note.className = "player-shot-notice";
      note.setAttribute("role", "status");
      c.appendChild(note);
    }
    note.textContent = text;
    note.classList.toggle("is-danger", !!danger);
    clearTimeout(this._shotNoticeTimer);
    this._shotNoticeTimer = setTimeout(() => note.remove(), 1800);
  }

  /** Имя файла снимка кадра: AsoPlay-{id тайтла}-ep{серия}-{чч}-{мм}-{сс}.png; время — из payload.time, иначе
   *  последняя позиция плеера */
  _screenshotFilename(payload = {}) {
    const animeId = this.anime?.mal_id || this.anime?.id || "anime";
    const ep = this.episodes[this.currentEp]?.num || this.currentEp + 1 || "episode";
    const secs = Math.max(0, Math.floor(Number(payload.time) || this._lastTime || 0));
    const hh = String(Math.floor(secs / 3600)).padStart(2, "0");
    const mm = String(Math.floor((secs % 3600) / 60)).padStart(2, "0");
    const ss = String(secs % 60).padStart(2, "0");
    return `AsoPlay-${animeId}-ep${ep}-${hh}-${mm}-${ss}.png`;
  }

  /** Сохранить снимок кадра из payload.dataUrl файлом PNG (имя — _screenshotFilename) и плашка «Скриншот
   *  сохранён»; не PNG — «Скриншот недоступен для этого источника», сбой — «Не удалось сохранить скриншот» */
  async _downloadPlayerScreenshot(payload = {}) {
    const dataUrl = String(payload.dataUrl || "");
    if (!dataUrl.startsWith("data:image/png")) {
      this._flashPlayerNotice("Скриншот недоступен для этого источника", true);
      return;
    }
    try {
      const blob = await (await fetch(dataUrl)).blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = this._screenshotFilename(payload);
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      this._flashPlayerNotice("Скриншот сохранён");
    } catch (_) {
      this._flashPlayerNotice("Не удалось сохранить скриншот", true);
    }
  }

  /** Сообщение кадра о снимке: asoplay:screenshot — сохранить снимок, asoplay:screenshot-error — красная плашка с
   *  его текстом (иначе «Скриншот недоступен»). true — если сообщение о снимке, иначе false */
  _handlePlayerScreenshotMessage(data) {
    if (data?.type === "asoplay:screenshot") {
      this._downloadPlayerScreenshot(data);
      return true;
    }
    if (data?.type === "asoplay:screenshot-error") {
      this._flashPlayerNotice(data.message || "Скриншот недоступен", true);
      return true;
    }
    return false;
  }

  /** Сообщения кадра о громкости. asoplay:storage — хранилище кадра для его хоста (playerVolume.rememberStorage);
   *  kodik_player_volume_change (его шлют Kodik и наш кадр) — громкость в хранилище страницы (localStorage
   *  av_player_volume, playerVolume.save); в обоих случаях true. Kodik громкость не хранит: при его первом play
   *  или старте видео ему уходит сохранённая громкость и «без звука», если было, — один раз за кадр; возврат false */
  _handlePlayerVolumeMessage(data) {
    if (data?.type === "asoplay:storage") {
      playerVolume.rememberStorage(this._frameHost, data.entries);
      return true;
    }
    if (data?.key === "kodik_player_volume_change") {
      playerVolume.save(data.value);
      return true;
    }
    // Kodik keeps no volume in its storage; its API takes ours once it plays.
    if (this._frameIsKodik && !this._kodikVolumeSent
        && (data?.key === "kodik_player_play" || data?.key === "kodik_player_video_started")) {
      this._kodikVolumeSent = true;
      const saved = playerVolume.load();
      const target = this._iframeEl?.contentWindow;
      if (saved && target) {
        target.postMessage({ key: "kodik_player_api", value: { method: "volume", volume: saved.volume } }, "*");
        if (saved.muted) target.postMessage({ key: "kodik_player_api", value: { method: "mute" } }, "*");
      }
    }
    return false;
  }

  /** Чат серии (js/chat/episode-chat.js) — на серию num: значок у «Эпизод N», комментарии этой серии, полоски
   *  поверх видео. Чат создаётся один раз, с перемоткой, входом, окнами и подписками на комментарии; с ним —
   *  слушатель полноэкранного режима: кадру уходит, раскрыт ли контейнер видео. Открыли по ссылке с ?ep= — чат
   *  показывается сам, один раз. Ушли со страницы или нет номера — ничего */
  _chatEpisode(num) {
    if (this.destroyed || !num) return;
    if (!this._chat) {
      this._chat = new EpisodeChat({
        malId: this.malId, backend: BACKEND, user: () => state.user, seek: t => this._seekPlayer(t),
        ago: account.ago, site: () => account.socialSiteUrl(), gate: () => account.openGate("comments"),
        confirm: account.confirmWithCountdown, dialog: account.openDialog,
        watch: objects => realtime.watchComments(objects), sheetDrag: SheetDrag,
      });
      this._chat.setSeek(!!this._seekKind);
      this._onFullscreen = () => {
        const on = !!document.fullscreenElement && document.fullscreenElement === $(".sp-video");
        this._iframeEl?.contentWindow?.postMessage({ type: "asoplay:fullscreen-state", on }, "*");
      };
      document.addEventListener("fullscreenchange", this._onFullscreen);
    }
    this._chat.setEpisode(num);
    if (this._openChatOnce) { this._openChatOnce = false; this._chat.show(); }
  }

  /** Как перематывать в этом кадре: frame — наш кадр (asoplay:seek), kodik — API Kodik, пусто — никак, и минуты в
   *  чате — простой текст. Отметка recover снимается: пока кадр не скажет recover в frame-ready, просьбы
   *  пересоздать кадр и проверить сервер (asoplay:frame-reload, asoplay:frame-check — js/player/frame-reload.js)
   *  не принимаются; начатую просьбу это не отменяет. Не наш кадр — клавиши кадру не уходят. Чату — можно ли
   *  перематывать, «Продолжить» — только для frame и kodik */
  _setSeek(kind) {
    this._seekKind = kind;
    this._frameRecover = false;  // кадр сам скажет recover в frame-ready (js/player/frame-reload.js)
    if (kind !== "frame") this._frameKeys = this._frameVolumeKeys = false;  // клавиши — только кадру, который их ждёт
    this._chat?.setSeek(!!kind);
    this._resume?.setCan(kind === "frame" || kind === "kodik");
  }

  /** Вход закрыт, а видео играет (rerender в boot): своё прежнего входа убрать сразу, не дожидаясь перестройки
   *  страницы, — списки и избранное (событие av:list-updated, state уже гостя), оценку, прогресс в строках серий и
   *  «Продолжить с» */
  clearPersonal() {
    window.dispatchEvent(new CustomEvent("av:list-updated", { detail: { mal_id: this.malId } }));
    renderRatingStars(this.malId);
    this._epProgress = new Map();
    for (const row of $$("#avEpisodesList .ep-row")) this._updateEpisodeRowProgress(Number(row.dataset.num));
    this._resume?.set(null, null);
  }

  /** «Продолжить с m:ss» (js/player/resume.js) для серии idx — у вошедшего, в серии, которую открыли как «где
   *  остановился»: кнопка создаётся один раз, точка — по прогрессу серии; у гостя точки нет */
  _offerResume(idx) {
    const num = Number(this.episodes[idx]?.num);
    this._resume ??= new ResumeButton(at => this._resumePlay(at));
    this._resume.set(num, state.user ? resumePoint(this._epProgress?.get(num)) : null);
  }

  /** Нажали «Продолжить»: перемотка на at и пуск. Наш кадр — asoplay:seek и, если play (по умолчанию да),
   *  asoplay:play; play: false — только перемотка, для пересозданного кадра, где зритель стоял на паузе
   *  (js/player/frame-reload.js). Kodik уже играл — только перемотка, без пуска (_seekPlayer); до своего старта он
   *  перемотку теряет, и она ждёт его пуска: нашего {method:"play"} или ▶ зрителя, если браузер не дал запустить
   *  видео без нажатия. Нет кадра или перемотки — ничего */
  _resumePlay(at, { play = true } = {}) {
    const target = this._iframeEl?.contentWindow;
    if (!target) return;
    if (this._seekKind === "frame") {
      target.postMessage({ type: "asoplay:seek", time: at }, "*");
      if (play) target.postMessage({ type: "asoplay:play" }, "*");
    } else if (this._seekKind === "kodik" && this._kodikStarted) {
      this._seekPlayer(at);
    } else if (this._seekKind === "kodik") {
      this._kodikPendingSeek = at;
      target.postMessage({ key: "kodik_player_api", value: { method: "play" } }, "*");
    }
  }

  /** Адрес пересоздаваемого кадра: src до #, после # — нынешняя громкость, хранилище кадра и extra (качество и
   *  скорость прежнего кадра), playerVolume.fragment */
  _frameReloadUrl(src, extra) {
    return src.split("#")[0] + playerVolume.fragment(this._frameHost, extra);
  }

  /** Сигналы плеера для «Продолжить» — до отсечки первых секунд: play, duration_update или time_update от Kodik —
   *  его старт, и отложенная перемотка выполняется; time_update — время для кнопки */
  _resumeSignal(d) {
    const key = String(d.key || "");
    if (this._frameIsKodik && /^kodik_player_(play|duration_update|time_update)$/.test(key)) {
      this._kodikStarted = true;
      if (this._kodikPendingSeek != null) {
        const at = this._kodikPendingSeek;
        this._kodikPendingSeek = null;
        this._seekPlayer(at);
      }
    }
    if (key === "kodik_player_time_update" && typeof d.value === "number") this._resume?.time(d.value);
  }

  /** Перемотать плеер на t секунд (целых, не меньше 0): наш кадр — asoplay:seek, иначе — API Kodik (seek). Нет
   *  кадра или перемотки — ничего */
  _seekPlayer(t) {
    const target = this._iframeEl?.contentWindow;
    if (!target || !this._seekKind) return;
    const time = Math.max(0, Math.floor(Number(t) || 0));
    if (this._seekKind === "frame") target.postMessage({ type: "asoplay:seek", time }, "*");
    else target.postMessage({ key: "kodik_player_api", value: { method: "seek", seconds: time } }, "*");
  }

  /** Сообщения нашего кадра. asoplay:frame-ready — что кадр умеет: перематывать (seek), принимать клавиши (keys),
   *  ↑ и ↓ (volumeKeys: кадр со старым кодом их не берёт, ими листают страницу), просить пересоздания (recover);
   *  пересозданный по просьбе — перемотка к позиции, а пуск — если зритель хотел показ (_frameReload.ready).
   *  asoplay:fullscreen — раскрыть на весь экран контейнер видео вместе с полосками, а если что-то уже на весь
   *  экран — выйти; не вышло (браузер не передал странице нажатие) — кадру ответ failed, и он раскрывается сам,
   *  без полосок. true — если сообщение из этих, иначе false */
  _handleChatFrameMessage(data) {
    if (data?.type === "asoplay:frame-ready") {
      this._setSeek(data.seek === true ? "frame" : null);
      this._frameKeys = data.keys === true;
      this._frameVolumeKeys = data.volumeKeys === true;  // кадр со старым кодом ↑ и ↓ не берёт — им листают страницу
      this._frameRecover = data.recover === true;
      this._frameReload.ready();  // пересоздан по просьбе: перемотка к позиции и пуск
      return true;
    }
    if (data?.type !== "asoplay:fullscreen") return false;
    const box = $(".sp-video");
    // failed — страница не смогла (браузер не передал ей нажатие): кадр раскрывается сам, без полосок
    const reply = (on, failed = false) => this._iframeEl?.contentWindow?.postMessage({ type: "asoplay:fullscreen-state", on, failed }, "*");
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else if (box?.requestFullscreen) box.requestFullscreen().then(() => reply(true)).catch(() => reply(false, true));
    else reply(false, true);
    return true;
  }

  /** Ссылка на эту страницу тайтла: путь страницы на этом сайте, без запроса и якоря; без пути или при сбое —
   *  /anime/{id}/ */
  _playerAnimeUrl() {
    try {
      return new URL(location.pathname || `/anime/${this.malId}/`, location.origin).href;
    } catch (_) {
      return `${location.origin}/anime/${this.malId}/`;
    }
  }

  /** Скопировать ссылку на тайтл (_playerAnimeUrl): буфер обмена браузера, без него — старым способом через
   *  скрытое поле; плашка «Ссылка на аниме скопирована» или «Не удалось скопировать ссылку» */
  async _copyPlayerAnimeLink() {
    const url = this._playerAnimeUrl();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        throw new Error("clipboard unavailable");
      }
      this._flashPlayerNotice("Ссылка на аниме скопирована");
    } catch (_) {
      try {
        const field = document.createElement("textarea");
        field.value = url;
        field.setAttribute("readonly", "");
        field.style.cssText = "position:fixed;left:-9999px;top:-9999px";
        document.body.appendChild(field);
        field.select();
        document.execCommand("copy");
        field.remove();
        this._flashPlayerNotice("Ссылка на аниме скопирована");
      } catch {
        this._flashPlayerNotice("Не удалось скопировать ссылку", true);
      }
    }
  }

  /** Попросить кадр снять снимок (asoplay:capture-screenshot); кадра нет или сбой — плашка «Скриншот недоступен
   *  для этого плеера» */
  _requestPlayerScreenshot() {
    try {
      if (!this._iframeEl?.contentWindow) throw new Error("iframe unavailable");
      this._iframeEl.contentWindow.postMessage({ type: "asoplay:capture-screenshot" }, "*");
    } catch (_) {
      this._flashPlayerNotice("Скриншот недоступен для этого плеера", true);
    }
  }

  /** Убрать меню кадра со страницы вместе со слушателями клика мимо и Esc */
  _hidePlayerContextMenu() {
    this._playerContextMenuEl?.remove();
    this._playerContextMenuEl = null;
    if (this._onPlayerMenuOutside) {
      document.removeEventListener("pointerdown", this._onPlayerMenuOutside, true);
      this._onPlayerMenuOutside = null;
    }
    if (this._onPlayerMenuKeydown) {
      document.removeEventListener("keydown", this._onPlayerMenuKeydown);
      this._onPlayerMenuKeydown = null;
    }
  }

  /** Пункт меню кадра: меню закрывается; screenshot — снимок, copy-link — ссылка на тайтл, animesocial —
   *  AnimeSocial в новой вкладке; другое — только закрыть */
  _runPlayerMenuAction(action) {
    this._hidePlayerContextMenu();
    if (action === "screenshot") this._requestPlayerScreenshot();
    else if (action === "copy-link") this._copyPlayerAnimeLink();
    else if (action === "animesocial") window.open("https://AnimeSocial.online", "_blank", "noopener,noreferrer");
  }

  /** Меню кадра у точки (clientX, clientY), в пределах окна с отступом 8 px: «Сделать скриншот», «Копировать
   *  ссылку на аниме», «Открыть AnimeSocial» и подпись «AsoPlayer 0.0.1»; прежнее закрывается. Закрывают меню клик
   *  мимо и Esc — их слушатели ставятся со следующего тика */
  _showPlayerContextMenu(clientX, clientY) {
    this._hidePlayerContextMenu();
    const menu = document.createElement("div");
    menu.className = "ed-menu asoplayer-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `
      <button type="button" class="ed-menu__item" role="menuitem" data-action="screenshot"><i class="fas fa-camera" aria-hidden="true"></i>Сделать скриншот</button>
      <button type="button" class="ed-menu__item" role="menuitem" data-action="copy-link"><i class="fas fa-link" aria-hidden="true"></i>Копировать ссылку на аниме</button>
      <button type="button" class="ed-menu__item" role="menuitem" data-action="animesocial"><i class="fas fa-users" aria-hidden="true"></i>Открыть AnimeSocial</button>
      <div class="ed-menu__divider" role="separator"></div>
      <div class="asoplayer-menu-brand">AsoPlayer 0.0.1</div>
    `;
    menu.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-action]");
      if (!button) return;
      this._runPlayerMenuAction(button.dataset.action);
    });
    document.body.appendChild(menu);
    const gap = 8;
    const rect = menu.getBoundingClientRect();
    const maxX = Math.max(gap, window.innerWidth - rect.width - gap);
    const maxY = Math.max(gap, window.innerHeight - rect.height - gap);
    menu.style.left = `${Math.min(Math.max(gap, clientX), maxX)}px`;
    menu.style.top = `${Math.min(Math.max(gap, clientY), maxY)}px`;
    this._playerContextMenuEl = menu;
    this._onPlayerMenuOutside = (event) => {
      if (!this._playerContextMenuEl?.contains(event.target)) this._hidePlayerContextMenu();
    };
    this._onPlayerMenuKeydown = (event) => {
      if (event.key === "Escape") this._hidePlayerContextMenu();
    };
    setTimeout(() => {
      document.addEventListener("pointerdown", this._onPlayerMenuOutside, true);
      document.addEventListener("keydown", this._onPlayerMenuKeydown);
    }, 0);
  }

  /** Сообщения кадра о меню: asoplay:player-pointerdown — нажатие в кадре закрывает меню;
   *  asoplay:player-context-menu — меню в точке нажатия (координаты кадра плюс его место на странице). true — если
   *  сообщение из этих, иначе false */
  _handlePlayerContextMenuMessage(data) {
    if (data?.type === "asoplay:player-pointerdown") {
      this._hidePlayerContextMenu();
      return true;
    }
    if (data?.type !== "asoplay:player-context-menu") return false;
    const iframe = this._iframeEl;
    const rect = iframe?.getBoundingClientRect?.();
    const baseX = rect ? rect.left : 0;
    const baseY = rect ? rect.top : 0;
    const x = baseX + (Number(data.x) || 0);
    const y = baseY + (Number(data.y) || 0);
    this._showPlayerContextMenu(x, y);
    return true;
  }

  /** Слушатели плеера, один раз на плеер. Сообщения кадров (yummyani, Kodik, Aksor и наш), когда кадр есть,
   *  принимаются только от него — от его окна или его источника: иначе чужая страница могла бы включить
   *  автопереход и подделать прогресс. По порядку: пересоздание кадра, меню, снимок, громкость, сообщения нашего
   *  кадра; остальное — сигналы «Продолжить» и «играет», отметка, что плеер озвучки подаёт сигналы. Первые 5 с
   *  после пуска серии дальше не считаются. Время — позиция, чат и точка прогресса; длительность — если больше 30
   *  с; play — был сигнал плеера; конец серии (по ключу или по состоянию) — отметка досмотра и, если она удалась,
   *  автопереход; позиция за 3 с до конца — отметка досмотра. Клавиши со страницы (js/player/keys.js): ← → и
   *  пробел — нашему кадру, если он их берёт; ↑ и ↓ — ему же или громкостью Kodik через его API, по правилу как у
   *  YouTube: играет, во весь экран или последним нажимали по блоку плеера (сам плеер, его кнопки, выбор серии);
   *  другие плееры клавиш не получают */
  _setupAutoNext() {
    if (this._msgBound) return;
    this._msgBound = true;
    this._lastTime = 0;
    this._duration = 0;
    this._autoFired = false;
    this._playStartedAt = 0;
    this._sawPlaybackSignal = false;
    this._playheadMin = 0;
    this._onMessage = (e) => {
      if (this.destroyed) return;
      const iframe = this._iframeEl;
      if (iframe) {
        const fromDirectFrame = e.source === iframe.contentWindow;
        let fromFrameOrigin = false;
        try {
          fromFrameOrigin = !!e.origin && new URL(iframe.src).origin === e.origin;
        } catch (_) {}
        if (!fromDirectFrame && !fromFrameOrigin) return;
      }
      const d = e.data;
      if (d && typeof d === "object" && this._frameReload.message(d, e)) return;
      if (d && typeof d === "object" && this._handlePlayerContextMenuMessage(d)) return;
      if (d && typeof d === "object" && this._handlePlayerScreenshotMessage(d)) return;
      if (d && typeof d === "object" && this._handlePlayerVolumeMessage(d)) return;
      if (d && typeof d === "object" && this._handleChatFrameMessage(d)) return;
      if (d && typeof d === "object") { this._resumeSignal(d); this._trackPlaying(d); }
      this._dubSawEvent = true;
      const since = Date.now() - (this._playStartedAt || 0);
      if (since < 5000) return;
      let key = "", val = null;
      if (typeof d === "string") {
        try { const p = JSON.parse(d); key = p.key || p.event || p.type || ""; val = p.value ?? p.time ?? p.data; }
        catch { key = d; }
      } else if (d && typeof d === "object") {
        key = d.key || d.event || d.type || "";
        val = d.value ?? d.time ?? d.data;
      }
      if (!key) return;
      const k = String(key).toLowerCase();
      const vObj = val && typeof val === "object" ? val : null;
      const n = typeof val === "number" ? val
              : (vObj && typeof vObj.current_time === "number") ? vObj.current_time
              : (vObj && typeof vObj.time === "number") ? vObj.time
              : null;
      const vState = (vObj && (vObj.state || vObj.status)) ? String(vObj.state || vObj.status).toLowerCase() : "";
      if (vObj && typeof vObj.duration === "number" && vObj.duration > 30) this._duration = vObj.duration;
      if (k.includes("time_update") || k === "timeupdate") {
        if (n != null) {
          this._lastTime = n;
          this._chat?.time(n, this._duration);
          if (n > 0) this._sawPlaybackSignal = true;
          if (n > 0 && (!this._playheadMin || n < this._playheadMin)) this._playheadMin = n;
          const epNum = this.episodes[this.currentEp]?.num;
          const secs = Math.floor(n);
          const dur = Math.floor(this._duration || 0);
          this._recordProgressPoint(epNum, secs, dur);
        }
      }
      else if (k.includes("duration")) { if (n != null && n > 30) this._duration = n; }
      else if (k === "play" || k === "playing" || k.includes("player_play")) {
        this._sawPlaybackSignal = true;
      }
      else if (k === "end" || k === "ended" || k === "finish" || k === "finished" || k === "complete" || k.includes("video_end") || k.includes("playback_finished")) {
        if (this._recordCurrentEpisodeComplete({ allowEndedSignal: true })) this._maybeAutoNext("ended");
      }
      if (vState === "end" || vState === "ended" || vState === "finished" || vState === "complete") {
        if (this._recordCurrentEpisodeComplete({ allowEndedSignal: true })) this._maybeAutoNext("ended");
      }
      if (this._duration > 30 && this._lastTime >= this._duration - 3) {
        this._recordCurrentEpisodeComplete();
      }
    };
    window.addEventListener("message", this._onMessage);
    // Клавиши с фокусом на странице (js/player/keys.js): ← → и пробел — нашему кадру; ↑ и ↓ — ему же или громкостью
    // Kodik через его API, по правилу как у YouTube: играет, во весь экран или последним нажимали по блоку плеера
    // (сам плеер, его кнопки, выбор серии); другие плееры клавиш не получают
    this._unbindKeys = bindPlayerKeys(() => {
      const win = this._iframeEl?.contentWindow;
      if (!win) return null;
      if (this._frameKeys && this._seekKind === "frame") return { frame: win, volumeKeys: this._frameVolumeKeys };
      return this._frameIsKodik ? { volume: dir => this._kodikVolumeStep(dir) } : null;
    }, {
      playing: () => this._playing,
      fullscreen: () => !!document.fullscreenElement
        && (document.fullscreenElement === $(".sp-video") || document.fullscreenElement === this._iframeEl),
      box: "#avPlayerCard, .ep-panel",
    });
  }

  /** Играет ли видео — по сигналам play, pause и конца серии от нашего кадра и Kodik (ключи kodik_player_*): нужно
   *  правилу ↑ и ↓ со страницы */
  _trackPlaying(d) {
    const key = String(d.key || "");
    if (key === "kodik_player_play" || key === "kodik_player_video_started") this._playing = true;
    else if (key === "kodik_player_pause" || key === "kodik_player_video_ended") this._playing = false;
  }

  /** ↑ и ↓ со страницы для Kodik (dir +1 или −1): шаг 10 %, как у его клавиш внутри кадра, через его API, и «без
   *  звука» на нуле; отправное — сохранённая громкость (Kodik сообщает каждую смену), новая тоже сохраняется.
   *  Уровень — наша плашка поверх кадра на 1 с («Громкость N %» или «Звук выключен»): его собственная снаружи не
   *  вызывается. Нет кадра — ничего */
  _kodikVolumeStep(dir) {
    const target = this._iframeEl?.contentWindow;
    if (!target) return;
    const saved = playerVolume.load() || { volume: 1, muted: false };
    const heard = saved.muted ? 0 : saved.volume;
    const next = Math.min(1, Math.max(0, Math.round((heard + dir * 0.1) * 100) / 100));
    target.postMessage({ key: "kodik_player_api", value: { method: "volume", volume: next } }, "*");
    target.postMessage({ key: "kodik_player_api", value: { method: next > 0 ? "unmute" : "mute" } }, "*");
    playerVolume.save({ volume: next, muted: next <= 0 });
    const box = $(".sp-video");
    if (!box) return;
    let plate = box.querySelector(".sp-volume-level");
    if (!plate) {
      plate = document.createElement("div");
      plate.className = "sp-volume-level";
      plate.setAttribute("role", "status");
      box.append(plate);
    }
    plate.textContent = next > 0 ? `Громкость ${Math.round(next * 100)} %` : "Звук выключен";
    plate.hidden = false;
    clearTimeout(this._volumeLevelTimer);
    this._volumeLevelTimer = setTimeout(() => { plate.hidden = true; }, 1000);
  }
  /** Автопереход на следующую серию по концу серии (kind ended, иначе ничего): один раз за серию, с включённым
   *  автопереходом и не с последней серии. Не идёт, если позиция известна и до конца больше секунды (некоторые
   *  плееры шлют «complete» раньше). Позиция дошла до конца с более раннего места этой серии — настоящий конец;
   *  голый сигнал конца ждёт минуту и половину серии от пуска */
  _maybeAutoNext(kind) {
    if (kind !== "ended") return;
    if (this._autoFired || this.destroyed) return;
    if (!state.autoNext) return;
    if (this.currentEp >= this.episodes.length - 1) return;
    // Some embedded players emit broad "complete" messages before the actual
    // media end. If we still know the playhead is behind the duration, do not
    // skip the final seconds.
    if (this._duration > 30 && this._lastTime > 0 && this._lastTime < this._duration - 1) return;
    // A playhead that reached the end from earlier in this episode is a real
    // end: watched through, started mid-episode, rewound or seeked there. Only
    // a bare end signal waits for the clock: a minute and half the episode.
    const played = this._duration > 30 && this._lastTime - this._playheadMin >= 3;
    const elapsedMs = Date.now() - (this._playStartedAt || 0);
    if (!played && (elapsedMs < 60_000 || (this._duration > 30 && elapsedMs < this._duration * 500))) return;
    this._autoFired = true;
    this.playEpisode(this.currentEp + 1);
  }

  /** Сторож досмотра раз в 2 с: с включённым автопереходом и не на последней серии позиция за 3 с до конца
   *  отмечает серию досмотренной. Только по времени плеера, не по времени на странице; прежний сторож снимается,
   *  после автоперехода или ухода со страницы — останавливается */
  _armFallback() {
    if (this._fallbackInt) { clearInterval(this._fallbackInt); this._fallbackInt = null; }
    this._fallbackInt = setInterval(() => {
      if (this.destroyed || this._autoFired) { clearInterval(this._fallbackInt); return; }
      const d = this._duration, t = this._lastTime;
      // Watchdog only mirrors real player time. Never estimate watch progress
      // from wall-clock time spent on the page.
      if (!state.autoNext) return;
      if (this.currentEp >= this.episodes.length - 1) return;
      if (d > 30 && t >= d - 3) {
        this._recordCurrentEpisodeComplete();
      }
    }, 2000);
  }

  /** Кнопки плеера, каждая — один раз: «Озвучка» открывает и закрывает окно озвучек; закрывают его и клик мимо
   *  окна и кнопки, клик по затемнению (.sp-dub-scrim с data-dub-close, на телефоне — фон под листом) и Esc.
   *  «Предыдущая» и «Следующая» — соседние серии; «Автопереключение серий» — как в настройках, его смена
   *  сохраняется */
  _bindPlayerControls() {
    const trigger = $("#avDubTrigger");
    const pop = $("#avDubPop");
    if (trigger && !trigger._bound) {
      trigger._bound = true;
      trigger.addEventListener("click", e => {
        e.stopPropagation();
        this.toggleDubPop();
      });
      document.addEventListener("click", e => {
        if (pop?.hidden) return;
        if (e.target.closest?.("[data-dub-close]") || (!pop.contains(e.target) && !trigger.contains(e.target))) this.closeDubPop();
      });
      document.addEventListener("keydown", e => {
        if (e.key === "Escape" && pop && !pop.hidden) this.closeDubPop();
      });
    }
    const prev = $("#avPrevEp");
    const next = $("#avNextEp");
    if (prev && !prev._bound) {
      prev._bound = true;
      prev.addEventListener("click", () => { if (this.currentEp > 0) this.playEpisode(this.currentEp - 1); });
    }
    if (next && !next._bound) {
      next._bound = true;
      next.addEventListener("click", () => { if (this.currentEp < this.episodes.length - 1) this.playEpisode(this.currentEp + 1); });
    }
    const cb = $("#avAutoNext");
    if (cb && !cb._bound) {
      cb._bound = true;
      cb.checked = state.autoNext;
      cb.addEventListener("change", () => prefs.setAutoNext(cb.checked));
    }
  }

  /** Клип или промо-ролик ли тайтл — только по типу (NON_ANIME_TYPES): у настоящих ONA и TV-короткометражек серия
   *  бывает в минуту; у сеток каталога свой фильтр по длительности (_isRealAnime) */
  _isNonAnime() {
    // Type only: real ONA/TV shorts can run a minute per episode. Catalog grids
    // keep their own duration filter (_isRealAnime).
    return NON_ANIME_TYPES.has(this.anime?.type);
  }

  /** Когда тайтл выйдет: не анонс (в статусе нет «not yet») — null; дата начала показа в будущем — она; даты нет,
   *  она не разбирается или уже прошла — unknown */
  _nextAiringDate() {
    const a = this.anime;
    const status = (a?.status || "").toLowerCase();
    if (!status.includes("not yet")) return null;
    const iso = a?.aired?.from;
    if (!iso) return "unknown";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "unknown";
    return d > new Date() ? d : "unknown";
  }

  /** «Скоро» на месте плеера. Есть дата (Date) — отсчёт «До выхода осталось» по секундам и дата по-русски; дошёл
   *  до нуля — init заново, но сведения Jikan те же («not yet aired», дата уже прошла): снова «Скоро» без даты,
   *  источники не ищутся; ушли со страницы — отсчёт останавливается. Без даты — «Аниме анонсировано», премьера не
   *  объявлена. Список серий — «Серий пока нет». Нет места плеера — ничего */
  renderComingSoon(releaseAt) {
    const ov = $("#avPlayerOverlay");
    if (!ov) return;
    const hasDate = releaseAt instanceof Date;
    ov.innerHTML = hasDate ? `
      <div class="coming-soon">
        <div class="coming-title">До выхода осталось</div>
        <div class="coming-timer" id="avCountdown">
          <div class="ct-cell"><span class="ct-num" data-k="d">—</span><span class="ct-lbl">дней</span></div>
          <div class="ct-sep">:</div>
          <div class="ct-cell"><span class="ct-num" data-k="h">—</span><span class="ct-lbl">часов</span></div>
          <div class="ct-sep">:</div>
          <div class="ct-cell"><span class="ct-num" data-k="m">—</span><span class="ct-lbl">минут</span></div>
          <div class="ct-sep">:</div>
          <div class="ct-cell"><span class="ct-num" data-k="s">—</span><span class="ct-lbl">секунд</span></div>
        </div>
        <div class="coming-date">${releaseAt.toLocaleString("ru-RU", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}</div>
      </div>` : `
      <div class="coming-soon">
        <div class="coming-title">Аниме анонсировано</div>
        <div class="coming-date">Дата премьеры пока не объявлена. Серии появятся здесь, когда аниме начнёт выходить.</div>
      </div>`;
    ov.classList.remove("hide");
    $("#avEpisodesList").innerHTML = errorPage({ title: "Серий пока нет", message: "Аниме ещё не вышло.", icon: "fas fa-hourglass-half" });
    if (!hasDate) return;
    const tick = () => {
      if (this.destroyed) { clearInterval(this._countdownInt); return; }
      const diff = releaseAt.getTime() - Date.now();
      if (diff <= 0) {
        clearInterval(this._countdownInt);
        this.init();
        return;
      }
      const d = Math.floor(diff / 86400000);
      const h = Math.floor((diff % 86400000) / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      const c = $("#avCountdown");
      if (!c) return;
      const pad = n => String(n).padStart(2, "0");
      c.querySelector('[data-k="d"]').textContent = d;
      c.querySelector('[data-k="h"]').textContent = pad(h);
      c.querySelector('[data-k="m"]').textContent = pad(m);
      c.querySelector('[data-k="s"]').textContent = pad(s);
    };
    tick();
    this._countdownInt = setInterval(tick, 1000);
  }

  /** «Видео недоступно» на месте плеера: убрано по требованию правообладателя, описание, списки и оценки остаются;
   *  список серий — «Серий нет». Нет места плеера — ничего */
  renderTakedown() {
    const ov = $("#avPlayerOverlay");
    if (!ov) return;
    ov.innerHTML = `
      <div class="unavail">
        <div class="unavail-icon"><i class="fas fa-ban" aria-hidden="true"></i></div>
        <div class="unavail-title">Видео недоступно</div>
        <div class="unavail-sub">Его убрали по требованию правообладателя. Описание, списки и оценки остаются.</div>
      </div>`;
    ov.classList.remove("hide");
    const list = $("#avEpisodesList");
    if (list) list.innerHTML = errorPage({ title: "Серий нет", message: "Видео этого тайтла недоступно по требованию правообладателя.", icon: "fas fa-ban" });
  }

  /** Кнопка «Не работает» — с первой секунды, один раз (нет её — ничего): жалоба нужнее всего, когда видео так и
   *  не нашлось. Жалоба уходит с тем, что сейчас в плеере (_reportContext); у скрытого тайтла кнопки нет —
   *  жаловаться не на что */
  _bindReport() {
    const report = $("#avReportBtn");
    if (!report || report._bound) return;
    report._bound = true;
    report.hidden = site.isHidden(this.malId);
    report.addEventListener("click", () => account.openVideoReport(this._reportContext()));
  }

  /** Что сейчас в плеере — уходит модераторам с жалобой «Не работает»: тайтл, номер серии, озвучка, источник
   *  (озвучки, иначе активный) и хост кадра */
  _reportContext() {
    const ep = this.episodes?.[this.currentEp];
    const dub = this.currentDubs?.[this.currentDubIdx];
    return {
      malId: this.malId,
      episode: Number(ep?.num) || null,
      dub: dub?.label || "",
      source: dub?._src || this._activeSource || "",
      player: this._frameHost || "",
    };
  }

  /** «Видео пока не найдено» на месте плеера, или своё msg; пояснение — sub, иначе «Ни один источник не отдаёт это
   *  аниме…». Ссылка «Искать в DuckDuckGo» — по русскому, английскому и японскому названиям со словами «смотреть
   *  онлайн». Список серий — «Источник не найден». Нет места плеера — ничего */
  renderUnavailable(msg, sub = "") {
    const ruTitle = this.anime._ru || "";
    const enTitle = this.anime.title_english || this.anime.title || "";
    const jpTitle = this.anime.title_japanese || "";
    const parts = uniq([ruTitle, enTitle, jpTitle]).filter(Boolean);
    const ddgQuery = [...parts, "смотреть онлайн"].join(" ");
    const ddg = `https://duckduckgo.com/?q=${encodeURIComponent(ddgQuery)}`;
    const ov = $("#avPlayerOverlay");
    if (!ov) return;
    ov.innerHTML = `
      <div class="unavail">
        <div class="unavail-icon"><i class="fas fa-video-slash" aria-hidden="true"></i></div>
        <div class="unavail-title">${msg ? esc(msg) : "Видео пока не найдено"}</div>
        <div class="unavail-sub">${sub ? esc(sub) : "Ни один источник не отдаёт это аниме. Попробуйте найти его через поиск."}</div>
        <div class="unavail-links">
          <a href="${esc(ddg)}" target="_blank" rel="noopener" class="ed-btn ed-btn--secondary unavail-ddg">
            <i class="fas fa-magnifying-glass" aria-hidden="true"></i>Искать в DuckDuckGo
          </a>
        </div>
      </div>`;
    ov.classList.remove("hide");
    $("#avEpisodesList").innerHTML = errorPage({ title: "Источник не найден", message: "Серии появятся, когда аниме добавят в источники.", icon: "fas fa-video-slash" });
  }

  /** Запросы для поиска источников из названий titles: само название; в нём три значимых слова и больше (длиннее 4
   *  букв, не стоп-слова) — первые два, последние два (от четырёх слов) и каждое длиннее 6 букв; одно-два — самое
   *  длинное, если оно длиннее 5 букв. Без повторов, не больше 10 */
  _expandQueries(titles) {
    const STOP = new Set(["the","and","for","with","to","of","in","on","из","от","был","была","было","так","что","как","это","для","и","в","на","с","а","я","ей","им","их","же","ли","по","не","но","или","к","о","об","из","от"]);
    const out = new Set();
    for (const t of titles) {
      if (!t) continue;
      out.add(t);
      const words = t.replace(/[^\p{L}\s]/gu, " ").split(/\s+/).filter(w => w.length > 4 && !STOP.has(w.toLowerCase()));
      if (words.length >= 3) {
        out.add(words.slice(0, 2).join(" "));
        if (words.length >= 4) out.add(words.slice(-2).join(" "));
        for (const w of words) if (w.length > 6) out.add(w);
      } else if (words.length >= 1) {
        const longest = words.slice().sort((a, b) => b.length - a.length)[0];
        if (longest && longest.length > 5) out.add(longest);
      }
    }
    return [...out].slice(0, 10);
  }

  /** Поиск тайтла у источника src: серии уже есть и не refresh (по умолчанию нет) — true. Запросы (_expandQueries)
   *  — по два разом, сбой запроса — пусто; кандидат оценивается: похожесть названий, тот же MAL id — 1, чужой —
   *  минус 0,25, год (совпал +0,15, рядом +0,05, дальше трёх лет −0,2); оценка не ниже 1 — дальше не ищется;
   *  кандидаты без повторов (адрес, ключ или название). Лучший ниже 0,3 — false. Его серии (api.backendEpisodes):
   *  сбой — false; серий нет — false, а при оценке не ниже 1 — пометка «нашёлся без серий» (_matchedNoEps). Иначе
   *  серии с русскими названиями — в sources; true */
  async discoverBackend(src, { refresh = false } = {}) {
    if (!refresh && this.sources[`backend:${src}`]?.episodes?.length) return true;
    const yr = this.anime?.year;
    const mal = this.malId;
    const queries = this._expandQueries(this.titles);
    let best = null, bestScore = 0;

    const scoreCandidate = c => {
      const names = [c.title, c.title_en].filter(Boolean);
      let s = 0;
      for (const e of this.titles) for (const n of names) s = Math.max(s, titleSimilarity(n, e));
      const candidateMal = Number(c.mal_id);
      const hasCandidateMal = mal && c.mal_id != null && Number.isFinite(candidateMal);
      if (hasCandidateMal) {
        if (candidateMal === Number(mal)) s = Math.max(s, 1.0);
        else s -= 0.25;
      }
      if (yr && c.year) {
        const diff = Math.abs(c.year - yr);
        if (diff === 0) s += 0.15;
        else if (diff <= 1) s += 0.05;
        else if (diff > 3) s -= 0.2;
      }
      return s;
    };

    const seen = new Set();
    const consider = rows => {
      for (const c of rows || []) {
        const key = c.url || c.key || c.title;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const s = scoreCandidate(c);
        if (s > bestScore) { bestScore = s; best = c; }
      }
    };

    for (let i = 0; i < queries.length; i += 2) {
      const results = await Promise.all(
        queries.slice(i, i + 2).map(t => api.backendSearch(t, src, yr, mal).catch(() => []))
      );
      for (const r of results) consider(r);
      if (bestScore >= 1.0) break;
    }
    if (!best || bestScore < 0.3) return false;
    let eps = [];
    try { eps = await api.backendEpisodes(best.key, src); } catch { return false; }
    if (!eps?.length) {
      if (bestScore >= 1.0) this._matchedNoEps = true;
      return false;
    }
    this.sources[`backend:${src}`] = {
      label: src,
      episodes: eps.map((e, i) => ({
        num: e.num ?? i + 1,
        name: ruEpisodeTitle(e.title, e.num ?? i + 1),
        key: e.key, _src: src, preview: e.preview,
      })),
      meta: { title: best.title || this.titles[0], year: best.year },
      _isBackend: true,
    };
    return true;
  }

  /** Поиск источников волнами — по порядку _backendSourcePriority среди тех, что отдаёт сервер: свой плеер любимой
   *  озвучки — один и первым (иначе более быстрая коллекция выиграла бы первую волну), затем по 2, по 3 и
   *  остальные. Каждая волна ждёт до 6 с; как только у источника есть серии, он становится активным и рисуется
   *  (активный с сериями — остаётся). Новый поиск отменяет прежний, уход со страницы — тоже; источников нет —
   *  ничего */
  async discoverWithFallback() {
    const priority = this._backendSourcePriority();
    const available = new Set(state.backendSources || []);
    const pool = priority.filter(s => available.has(s));
    if (!pool.length) return;
    // The favourite's own player goes alone, before the others: a faster collection would win the first wave
    const lead = pool[0] === this._favoriteSource() ? 1 : 0;

    const seq = (this._discoverySeq || 0) + 1;
    this._discoverySeq = seq;
    const adoptFoundSource = () => {
      if (this.destroyed || this._discoverySeq !== seq) return true;
      if (this._activeSource && this.sources[`backend:${this._activeSource}`]?.episodes?.length) return true;
      for (const s of pool) {
        if (this.sources[`backend:${s}`]?.episodes?.length) {
          this._activeSource = s;
          this._renderFoundSource();
          return true;
        }
      }
      return false;
    };

    const runWave = async (wave, waitMs) => {
      let pending = wave.length;
      if (!pending) return false;
      wave.forEach(src => {
        this.discoverBackend(src)
          .catch(() => null)
          .finally(() => {
            pending -= 1;
            adoptFoundSource();
          });
      });
      const deadline = Date.now() + waitMs;
      while (pending > 0 && Date.now() < deadline) {
        if (adoptFoundSource()) return true;
        await new Promise(r => setTimeout(r, 200));
      }
      return adoptFoundSource();
    };

    const waves = [pool.slice(0, lead), pool.slice(lead, lead + 2), pool.slice(lead + 2, lead + 5), pool.slice(lead + 5)];
    for (const wave of waves) {
      if (adoptFoundSource()) return;
      if (await runWave(wave, 6_000)) return;
      if (this.destroyed || this._discoverySeq !== seq) return;
    }
    adoptFoundSource();
  }

  /** Взять готовый источник: активный с сериями — рисуется он (поздний поиск не должен подсунуть другой источник к
   *  уже нарисованным ключам); иначе первый по порядку _backendSourcePriority с сериями становится активным и
   *  рисуется. Возврат — _renderFoundSource, ничего — false */
  _adoptAnyReadySource() {
    // A late discovery must not pair another source with already-rendered keys.
    if (this._activeSource && this.sources[`backend:${this._activeSource}`]?.episodes?.length) {
      return this._renderFoundSource();
    }
    for (const s of this._backendSourcePriority()) {
      if (this.sources[`backend:${s}`]?.episodes?.length) {
        this._activeSource = s;
        return this._renderFoundSource();
      }
    }
    return false;
  }

  /** Список серий заново: поиск по номеру и названию — с 12 серий; у строки — номер, название, отметка
   *  «просмотрено» (больше 90% или не дальше досмотренных), полоска прогресса от 0 до 95% и отметка текущей.
   *  Прогресс — с сервера (_epProgress), иначе из хранилища аккаунта. У вошедшего в последней серии с позицией —
   *  кнопка «Отметить как непросмотренную»: окно подтверждения, с Shift — сразу. Серию включают клик, Enter и
   *  пробел по строке */
  renderEpisodes() {
    const list = $("#avEpisodesList");
    const search = $("#avEpSearch");
    (search.closest(".ep-search-wrap") || search).hidden = this.episodes.length < 12;
    search.oninput = e => {
      const q = e.target.value.toLowerCase();
      $$(".ep-row", list).forEach(r => {
        const ok = !q || r.dataset.num.toLowerCase().includes(q) || r.dataset.name.toLowerCase().includes(q);
        r.style.display = ok ? "" : "none";
      });
    };
    list.innerHTML = "";
    const lastProgressEp = this._lastProgressEpisodeNum();
    const completedThrough = this._completedThroughEpisodeNum();
    this.episodes.forEach((e, i) => {
      // Предпочитаем серверный per-episode прогресс (включая implicit-complete
      // для серий, которые «перепрыгнули» при досмотре следующей). Fallback на
      // локальный state.watch для гостей / до hydrate.
      const serverProg = this._epProgress?.get(Number(e.num));
      const prog = serverProg || getProgress(this.malId, e.num);
      const pct = prog?.duration ? Math.min(100, ((prog.time ?? prog.seconds ?? 0) / prog.duration) * 100) : 0;
      const watched = pct > 90 || Number(e.num) <= completedThrough;
      const hasProgress = Number(prog?.seconds ?? prog?.time ?? 0) > 0;
      const canUnwatch = state.user && hasProgress && Number(e.num) === lastProgressEp;
      const b = document.createElement("div");
      b.className = "ep-row" + (i === this.currentEp ? " active" : "") + (watched ? " watched" : "");
      b.setAttribute("role", "button");
      b.tabIndex = 0;
      b.dataset.num = String(e.num);
      b.dataset.name = e.name;
      b.innerHTML = `
        <span class="ep-num">${e.num}</span>
        <span class="ep-name">${esc(e.name)}</span>
        <i class="fas fa-check ep-watched-icon" aria-hidden="true"></i>
        ${canUnwatch ? `
          <button type="button" class="ed-iconbtn ep-unwatch" aria-label="Отметить серию ${e.num} как непросмотренную" title="Отметить как непросмотренную">
            <i class="fas fa-rotate-left" aria-hidden="true"></i>
          </button>
          <div class="ep-unwatch-confirm" role="alertdialog" aria-label="Отметить серию как непросмотренную" hidden>
            <div class="ep-unwatch-confirm-text">Отметить серию ${e.num} как непросмотренную? Прогресс и активность этой серии удалятся, вернуть их нельзя.</div>
            <div class="ep-unwatch-confirm-actions">
              <button type="button" class="ed-btn ed-btn--danger ed-btn--sm ep-unwatch-yes">Отметить</button>
              <button type="button" class="ed-btn ed-btn--ghost ed-btn--sm ep-unwatch-no">Отмена</button>
            </div>
          </div>` : ""}
        ${pct > 0 && pct < 95 ? `<div class="ep-progress"><span style="width:${pct}%"></span></div>` : ""}`;
      b.addEventListener("click", () => this.playEpisode(i));
      b.addEventListener("keydown", ev => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          this.playEpisode(i);
        }
      });
      const unwatch = $(".ep-unwatch", b);
      if (unwatch) {
        unwatch.addEventListener("click", ev => {
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.shiftKey) this.markEpisodeUnwatched(e.num);
          else this.openEpisodeUnwatchConfirm(e.num, b);
        });
      }
      const confirm = $(".ep-unwatch-confirm", b);
      if (confirm) {
        confirm.addEventListener("click", ev => {
          ev.preventDefault();
          ev.stopPropagation();
        });
        $(".ep-unwatch-yes", confirm)?.addEventListener("click", ev => {
          ev.preventDefault();
          ev.stopPropagation();
          this.markEpisodeUnwatched(e.num);
        });
        $(".ep-unwatch-no", confirm)?.addEventListener("click", ev => {
          ev.preventDefault();
          ev.stopPropagation();
          this.closeEpisodeUnwatchConfirm();
        });
      }
      list.appendChild(b);
    });
  }
  /** Окно «Отметить серию N как непросмотренную?» в строке row; прежнее закрывается; в строке без окна — ничего */
  openEpisodeUnwatchConfirm(epNum, row) {
    this.closeEpisodeUnwatchConfirm();
    const pop = $(".ep-unwatch-confirm", row);
    if (!pop) return;
    row.classList.add("confirm-open");
    pop.hidden = false;
    this._unwatchConfirmEp = Number(epNum);
  }
  /** Закрыть открытые окна подтверждения «непросмотренной» в списке серий */
  closeEpisodeUnwatchConfirm() {
    $$("#avEpisodesList .ep-row.confirm-open").forEach(row => {
      row.classList.remove("confirm-open");
      const pop = $(".ep-unwatch-confirm", row);
      if (pop) pop.hidden = true;
    });
    this._unwatchConfirmEp = null;
  }
  /** Отметить серию epNum непросмотренной — вошедшему, по одной за раз: окно закрывается, кнопка «Отметить как
   *  непросмотренную» (.ep-unwatch) на время выключена — сама строка серии нажимается, прогресс и активность серии
   *  удаляются (account.store.markEpisodeUnwatched). Новый прогресс — из ответа, иначе запросом заново; список
   *  перерисован с отметкой текущей. Сбой — в консоль и строка «Не удалось снять отметку просмотра» */
  async markEpisodeUnwatched(epNum) {
    if (!state.user || this._unwatchingEp) return;
    const n = Number(epNum);
    const row = $(`#avEpisodesList .ep-row[data-num="${CSS.escape(String(n))}"]`);
    const btn = row ? $(".ep-unwatch", row) : null;
    this._unwatchingEp = n;
    if (btn) btn.disabled = true;
    try {
      this.closeEpisodeUnwatchConfirm();
      const r = await account.store.markEpisodeUnwatched(this.malId, n);
      if (Array.isArray(r?.progress)) this._setEpisodeProgressRows(r.progress);
      else await this._fetchEpisodeProgress();
      this.renderEpisodes();
      $$("#avEpisodesList .ep-row").forEach((b, idx) => b.classList.toggle("active", idx === this.currentEp));
    } catch (err) {
      console.warn("markEpisodeUnwatched failed", err);
      this.status("Не удалось снять отметку просмотра");
    } finally {
      this._unwatchingEp = null;
      if (btn) btn.disabled = false;
    }
  }
  /** Включить серию i. Ушли со страницы — ничего. Новый запрос (reqId): окно «непросмотренной» закрывается, счёт
   *  автоперехода и досмотра — с нуля, сторож досмотра (_armFallback), отметка текущей в списке; серии i нет —
   *  дальше ничего. Серия запоминается во вкладке; строка серии над плеером, «Продолжить» и чат — на неё;
   *  «Предыдущая» и «Следующая» выключены на краях; «Загружаем озвучки для N-й серии…». Озвучки — из кэша, иначе
   *  загрузка (с повтором при просроченном ключе); пусто — другой источник для этой серии
   *  (_tryAlternativeSourceForEpisode); всё ещё пусто — сбой загрузки исключением, иначе «Озвучки не найдены».
   *  Адреса кадров — заранее (_prefetchDubUrls). Активен свой плеер любимой озвучки, а кадра не дала ни одна
   *  озвучка (все ответили; у AniLibria и SameBand сейчас только потоки m3u8) — та же серия у обычных источников,
   *  любимая — там, и нашедшийся источник становится активным, дальше серии идут с него; не нашёлся — для
   *  следующих серий шаг не повторяется (после выбора озвучки _favoriteSource пуст); таймаут или устаревший ключ —
   *  не ответ, и запасной упал — остаёмся на своём. Затем выбор озвучки (_pickDubIndex), окно озвучек и пуск
   *  (playDub). Устаревший запрос — выход на каждом шаге; сбой — «Не удалось загрузить озвучки. Попробуйте ещё
   *  раз.» с повтором */
  async playEpisode(i) {
    if (this.destroyed) return;
    this.closeEpisodeUnwatchConfirm();
    const reqId = ++this._reqId;
    this.currentEp = i;
    this._autoFired = false;
    this._lastTime = 0;
    this._duration = 0;
    this._playStartedAt = Date.now();
    this._sawPlaybackSignal = false;
    this._playheadMin = 0;
    this._lastCompleteSignalEp = null;
    this._armFallback();
    $$("#avEpisodesList .ep-row").forEach((b, idx) => b.classList.toggle("active", idx === i));
    // aviev_watch_history теперь создаётся ТОЛЬКО серверным progress-event'ом,
    // когда просмотр перевалил за 5 минут. Не стартуем фейковые записи «просто
    // открыл страницу» — фид «Продолжить просмотр» должен быть честный.
    let ep = this.episodes[i];
    if (!ep) return;
    this._rememberTabEpisode(ep.num);
    $("#avEpInfo").innerHTML = `<span class="sp-ep-num">${ep.num}</span><span class="sp-ep-title">${esc(ep.name)}</span>`;
    this._resume?.episode(Number(ep.num));
    this._chatEpisode(ep.num);
    const p = $("#avPrevEp"), n = $("#avNextEp");
    if (p) p.disabled = i === 0;
    if (n) n.disabled = i === this.episodes.length - 1;
    this.status(`Загружаем озвучки для ${ep.num}-й серии…`);

    try {
      let dubs = this._dubsCache.get(ep.num);
      if (!dubs) {
        let loadError = null;
        try {
          dubs = await this._loadEpisodeDubs(ep, reqId, { retryStale: true });
        } catch (err) {
          loadError = err;
          console.warn("episode dubs failed", err);
          dubs = [];
        }
        if (reqId !== this._reqId) return;
        if (!dubs.length) {
          const fallback = await this._tryAlternativeSourceForEpisode(ep.num, reqId);
          if (reqId !== this._reqId) return;
          if (fallback) {
            ep = fallback.ep;
            dubs = fallback.dubs;
          }
        }
        if (!dubs.length) {
          if (loadError) throw loadError;
          this.status("Озвучки не найдены");
          return;
        }
        this._dubsCache.set(ep.num, dubs);
      }
      this.currentDubs = dubs;
      await this._prefetchDubUrls(dubs, reqId);
      if (reqId !== this._reqId) return;
      // Свой плеер любимой озвучки идёт первым, только если дал кадр, который страница играет. Каждая озвучка ответила
      // списком видео, и кадра нет ни в одном (у AniLibria и SameBand сейчас только потоки m3u8) — та же серия у
      // обычных источников, любимая — там. Таймаут или устаревший ключ — не ответ: остаёмся на своём, кадр дождётся
      // playDub. Запасной упал — тоже остаёмся на своих озвучках
      if (this._activeSource && this._activeSource === this._favoriteSource()
          && dubs.every(d => d._videosAnswered && !d.iframeUrl)) {
        let fallback = null;
        try {
          fallback = await this._tryAlternativeSourceForEpisode(ep.num, reqId);
        } catch (err) {
          console.warn("own player gave no frame, and the other sources failed", err);
        }
        if (reqId !== this._reqId) return;
        if (fallback) {
          ep = fallback.ep;
          dubs = fallback.dubs;
          this.currentDubs = dubs;
          await this._prefetchDubUrls(dubs, reqId);
          if (reqId !== this._reqId) return;
        }
      }

      const idx = this._pickDubIndex(dubs);
      this.currentDubIdx = idx;
      this.renderDubs();
      await this.playDub(idx);
    } catch (e) {
      if (reqId !== this._reqId || this.destroyed) return;
      console.warn("episode playback load failed", e);
      this.currentDubs = [];
      this.renderDubs();
      this.status("Не удалось загрузить озвучки. Попробуйте ещё раз.", {
        retry: () => this.playEpisode(this.currentEp),
      });
    }
  }

  /** Адреса кадров озвучек заранее — у всех без адреса, но с ключом и источником, разом, каждая до 4 с
   *  (api.backendVideos). Ответ со списком видео — отметка, что источник ответил (_videosAnswered), и адрес кадра,
   *  если он есть; таймаут или устаревший запрос — ничего; просроченный ключ — отметка _staleSourceKey */
  async _prefetchDubUrls(dubs, reqId) {
    const pending = dubs.filter(d => !d.iframeUrl && d._sourceKey && d._src);
    if (!pending.length) return;
    const timeout = (p, ms) => Promise.race([
      p, new Promise(r => setTimeout(() => r(null), ms)),
    ]);
    await Promise.all(pending.map(async d => {
      try {
        const vids = await timeout(api.backendVideos(d._sourceKey, d._src), 4000);
        if (!vids || reqId !== this._reqId) return;
        d._videosAnswered = true;  // источник ответил списком видео: есть кадр или нет — уже ответ, а не таймаут
        const iframe = vids.find(v => v.type === "iframe");
        if (iframe?.url) d.iframeUrl = iframe.url;
      } catch (err) {
        if (this._isStaleBackendKeyError(err)) d._staleSourceKey = true;
      }
    }));
  }
  /** Окно озвучек заново: озвучек нет — кнопка «Озвучка» скрыта. Иначе на кнопке — короткое имя текущей (без
   *  «Озвучка», «Субтитры», «Оригинал» в начале), в окне — «Озвучки» и «Субтитры» отдельными списками (заголовки с
   *  числом — если есть оба), текущая отмечена. Выбор озвучки запоминается во вкладке и для тайтла, она
   *  включается, окно закрывается */
  renderDubs() {
    const box = $("#avDubTabs");
    const trigger = $("#avDubTrigger");
    const label = $(".sp-dub-label");
    if (!box) return;
    box.innerHTML = "";

    if (!this.currentDubs.length) {
      if (trigger) trigger.style.display = "none";
      return;
    }
    if (trigger) trigger.style.display = "inline-flex";

    const cur = this.currentDubs[this.currentDubIdx];
    if (cur && label) {
      const short = cur.label.replace(/^(Озвучка|Субтитры|Оригинал)\s*/i, "").trim() || cur.label;
      label.textContent = short;
    }

    const voices = this.currentDubs.map((d, i) => ({ d, i })).filter(({ d }) => !this._isSubDub(d));
    const subs = this.currentDubs.map((d, i) => ({ d, i })).filter(({ d }) => this._isSubDub(d));
    const sections = [
      { title: "Озвучки", items: voices },
      { title: "Субтитры", items: subs },
    ].filter(s => s.items.length);

    sections.forEach(g => {
      const section = document.createElement("div");
      section.className = "sp-dub-section";
      if (sections.length > 1) {
        const title = document.createElement("div");
        title.className = "sp-dub-sec-title";
        title.innerHTML = `${esc(g.title)}<span class="ed-badge ed-badge--muted">${g.items.length}</span>`;
        section.appendChild(title);
      }
      const listWrap = document.createElement("div");
      listWrap.className = "sp-dub-list";
      g.items.forEach(({ d, i }) => {
        const b = document.createElement("button");
        const active = i === this.currentDubIdx;
        b.type = "button";
        b.className = "ed-menu__item sp-dub-item" + (active ? " is-active" : "");
        b.setAttribute("aria-pressed", String(active));
        const short = d.label.replace(/^(Озвучка|Субтитры|Оригинал)\s*/i, "").trim() || d.label;
        b.innerHTML = `<span class="sp-dub-name">${esc(short)}</span>${active ? '<i class="fas fa-check" aria-hidden="true"></i>' : ""}`;
        b.title = d.label;
        b.addEventListener("click", () => {
          this.currentDubIdx = i;
          this._sessionDubKey = this._dubKey(d);
          prefs.setDub(this.malId, this._sessionDubKey);
          this.playDub(i);
          this.closeDubPop();
        });
        listWrap.appendChild(b);
      });
      section.appendChild(listWrap);
      box.appendChild(section);
    });
  }

  /** Закрыть окно озвучек: фокус изнутри окна возвращается на кнопку «Озвучка», кнопка — закрытая, лист на
   *  телефоне снят */
  closeDubPop() {
    const pop = $("#avDubPop");
    const tr = $("#avDubTrigger");
    if (pop && !pop.hidden && pop.contains(document.activeElement)) tr?.focus({ preventScroll: true });
    if (pop) pop.hidden = true;
    if (tr) {
      tr.classList.remove("open");
      tr.setAttribute("aria-expanded", "false");
    }
    document.body.classList.remove("is-dub-sheet");
  }
  /** Открыть или закрыть окно озвучек. Открытое — кнопка «Озвучка» раскрыта; на телефоне (до 767 px) список — лист
   *  снизу: идёт за пальцем и закрывается смахиванием вниз (SheetDrag); фокус — на текущую озвучку, иначе на
   *  первую. Нет окна или кнопки — ничего */
  toggleDubPop() {
    const pop = $("#avDubPop");
    const tr = $("#avDubTrigger");
    if (!pop || !tr) return;
    const isOpen = !pop.hidden;
    if (isOpen) { this.closeDubPop(); return; }
    pop.hidden = false;
    tr.classList.add("open");
    tr.setAttribute("aria-expanded", "true");
    // On a phone the list is a bottom sheet: it follows the finger and closes when swiped down.
    const sheet = window.matchMedia("(max-width: 767px)").matches;
    document.body.classList.toggle("is-dub-sheet", sheet);
    const panel = pop.querySelector(".sp-dub-panel");
    if (sheet && panel) {
      SheetDrag.bind(panel, { scrim: pop.querySelector(".sp-dub-scrim"), scroll: ".sp-dub-panel", close: () => this.closeDubPop() });
    }
    (pop.querySelector(".sp-dub-item.is-active") || pop.querySelector(".sp-dub-item"))?.focus({ preventScroll: true });
  }
  /** Включить озвучку i текущей серии (нет её — ничего). Нет адреса кадра, а ключ озвучки есть (_sourceKey) —
   *  «Загружаем «…»…» и видео озвучки (api.backendVideos). Ключ просрочен и повтор разрешён (retryStale, по
   *  умолчанию да) — озвучки серии заново и та же озвучка по ключу (иначе первая), уже без повтора; сбой этой
   *  перезагрузки выходит из playDub исключением. Прочие сбои видео — как «видео нет»: ключ озвучки заново по
   *  списку источника (по подписи, иначе первая) и ещё раз, сбой — молча. Адрес кадра — из видео типа iframe. Нет
   *  — «Нет видео для «…»»; есть — кадр (createIframe), слой статуса скрыт. Устаревший запрос — выход */
  async playDub(i, { retryStale = true } = {}) {
    const d = this.currentDubs[i];
    if (!d) return;
    this.currentDubIdx = i;
    this.renderDubs();
    const reqId = this._reqId;

    if (!d.iframeUrl && d._sourceKey) {
      this.status(`Загружаем «${d.label}»…`);
      let vids = [];
      try { vids = await api.backendVideos(d._sourceKey, d._src) || []; }
      catch (err) {
        if (retryStale && this._isStaleBackendKeyError(err)) {
          const oldKey = this._dubKey(d);
          const freshDubs = await this._reloadCurrentEpisodeDubs(reqId);
          if (reqId !== this._reqId) return;
          if (freshDubs?.length) {
            const freshIdx = Math.max(0, freshDubs.findIndex(x => this._dubKey(x) === oldKey));
            this.currentDubIdx = freshIdx;
            this.renderDubs();
            return this.playDub(freshIdx, { retryStale: false });
          }
        }
      }
      if (reqId !== this._reqId) return;
      if (!vids?.length) {
        try {
          const ep = this.episodes[this.currentEp];
          const list = await api.backendSources(ep.yummyKey || ep.key, d._src || this._activeSource);
          if (reqId !== this._reqId) return;
          const match = list.find(s => s.name === d.label) || list[0];
          if (match) {
            d._sourceKey = match.key;
            vids = await api.backendVideos(match.key, d._src) || [];
            if (reqId !== this._reqId) return;
          }
        } catch {}
      }
      const iframe = vids.find(v => v.type === "iframe");
      if (iframe) d.iframeUrl = iframe.url;
    }

    if (!d.iframeUrl) { this.status(`Нет видео для «${d.label}»`); return; }
    this.createIframe(d.iframeUrl);
    this.hideOverlay();
    // Ранее здесь был 10-минутный таймер, который писал фейковую запись в
    // watch_history. Теперь всё это делает серверный progress-event при
    // seconds >= 300 — одна правда на фронте и на бэке.
  }

  /** Кадр плеера для адреса url; нет места плеера — ничего. Правый клик по месту плеера — наше меню (слушатель
   *  ставится один раз). Кадр идёт через прокси плеера (/player/frame); Kodik с адресом серии — напрямую по его
   *  пути с нашего хоста. Прокси на другом адресе, чем страница (локально 127.0.0.1 и localhost меняются местами),
   *  — кадру разрешён свой источник (allow-same-origin). К адресу — громкость и хранилище кадра
   *  (playerVolume.fragment). Кадр защищён: autoplay, fullscreen, picture-in-picture и encrypted-media — для всех,
   *  без allowfullscreen, без referrer, песочница со скриптами и presentation. Кадр уже есть — меняется только
   *  адрес, и только если он другой до #; новый адрес — снимаются отметки Kodik: громкость отправлена (при первом
   *  play новый кадр снова получит сохранённую), старт, отложенная перемотка, — и «играет»; перемотка — по виду
   *  кадра */
  createIframe(url) {
    const c = $("#artplayer");
    if (!c) return;
    if (!this._onPlayerContextMenu) {
      this._onPlayerContextMenu = (event) => {
        event.preventDefault();
        this._showPlayerContextMenu(event.clientX, event.clientY);
      };
      c.addEventListener("contextmenu", this._onPlayerContextMenu);
    }
    const playerProxyBase = (() => {
      if (BACKEND) return BACKEND;
      if (location.protocol === "http:" && location.port === "8787") {
        if (location.hostname === "127.0.0.1") return "http://localhost:8787";
        if (location.hostname === "localhost") return "http://127.0.0.1:8787";
      }
      return BACKEND;
    })();
    const proxiedOrigin = (() => {
      if (!playerProxyBase) return false;
      try { return new URL(playerProxyBase, location.origin).origin !== location.origin; }
      catch (_) { return false; }
    })();
    let playerUrl = `${playerProxyBase}/player/frame?url=${encodeURIComponent(url)}`;
    let allowSameOrigin = proxiedOrigin;
    let frameHost = "";
    try {
      const u = new URL(url);
      frameHost = u.hostname.toLowerCase();
      if (/(\.|^)kodikplayer\.com$/i.test(u.hostname)
          && /^\/(uv|video|seria|episode|season|serial)\//i.test(u.pathname)) {
        playerUrl = new URL(u.pathname + u.search, playerProxyBase || location.origin).href;
        try { allowSameOrigin = new URL(playerUrl).origin !== location.origin; }
        catch (_) { allowSameOrigin = false; }
      }
    } catch (_) {}
    this._frameHost = frameHost;
    this._frameIsKodik = /(\.|^)kodikplayer\.com$/.test(frameHost);
    playerUrl += playerVolume.fragment(frameHost);
    let iframe = c.querySelector("iframe");
    const hardenFrame = (node, sameOrigin = false) => {
      // Документ плеера за прокси — в CSP-песочнице без allow-same-origin, его адрес непрозрачный. Если прокси на другом
      // адресе, чем страница (локально), разрешение без «*» с ним не совпадало и полного экрана в плеере не было
      node.allow = "autoplay *; fullscreen *; picture-in-picture *; encrypted-media *";
      node.removeAttribute("allowfullscreen");
      node.referrerPolicy = "no-referrer";
      node.setAttribute("sandbox", `allow-scripts allow-presentation${sameOrigin ? " allow-same-origin" : ""}`);
    };
    if (iframe) {
      hardenFrame(iframe, allowSameOrigin);
      // The fragment only carries the saved volume, so it alone is no reason to reload.
      if (iframe.src.split("#")[0] !== playerUrl.split("#")[0]) {
        iframe.src = playerUrl;
        this._kodikVolumeSent = false;
        this._kodikStarted = false;
        this._kodikPendingSeek = null;
        this._playing = false;
        this._setSeek(this._frameIsKodik ? "kodik" : null);
      }
      this._iframeEl = iframe;
      return;
    }
    this._kodikVolumeSent = false;
    this._kodikStarted = false;
    this._kodikPendingSeek = null;
    this._playing = false;
    this._setSeek(this._frameIsKodik ? "kodik" : null);
    iframe = document.createElement("iframe");
    // Harden third-party players: keep playback features, block popups and
    // top-level navigation attempts from ad scripts inside the iframe.
    hardenFrame(iframe, allowSameOrigin);
    iframe.className = "player-frame";
    iframe.src = playerUrl;
    c.appendChild(iframe);
    this._iframeEl = iframe;
  }
  /** Убрать кадр: слушатель правого клика снят, место плеера очищено */
  destroyPlayer() {
    const c = $("#artplayer");
    if (c && this._onPlayerContextMenu) c.removeEventListener("contextmenu", this._onPlayerContextMenu);
    this._onPlayerContextMenu = null;
    if (c) c.innerHTML = "";
    this._iframeEl = null;
  }
  /** Строка статуса плеера m, слой статуса показывается; прежняя кнопка «Повторить» убирается при каждом вызове. С
   *  retry — новая «Повторить», спиннер скрыт; без — спиннер виден. Нет слоя — только строка */
  status(m, { retry } = {}) {
    const s = $("#avPlayerStatus");
    if (s) s.textContent = m;
    const o = $("#avPlayerOverlay");
    if (!o) return;
    o.querySelector(".player-retry")?.remove();
    const spinner = o.querySelector(".spinner");
    if (spinner) spinner.hidden = !!retry;
    if (retry) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ed-btn ed-btn--primary player-retry";
      button.textContent = "Повторить";
      button.onclick = retry;
      o.append(button);
    }
    o.classList.remove("hide");
  }
  /** Скрыть слой статуса поверх плеера */
  hideOverlay() { const o = $("#avPlayerOverlay"); if (o) o.classList.add("hide"); }
  /** Плеер уходит со страницы: таймеры сторожа, отсчёта и плашки, меню кадра, слушатели сообщений, клавиш и
   *  полноэкранного режима, «Продолжить», чат и уборка каркаса страницы (_shellCleanup) — сняты, кадр убран.
   *  destroyed — асинхронные шаги дальше ничего не рисуют */
  destroy() {
    this.destroyed = true;
    if (this._fallbackInt) clearInterval(this._fallbackInt);
    if (this._countdownInt) clearInterval(this._countdownInt);
    if (this._shotNoticeTimer) clearTimeout(this._shotNoticeTimer);
    this._hidePlayerContextMenu();
    if (this._onMessage) window.removeEventListener("message", this._onMessage);
    this._unbindKeys?.();
    this._resume?.destroy();
    if (this._onFullscreen) document.removeEventListener("fullscreenchange", this._onFullscreen);
    this._chat?.destroy();
    this._chat = null;
    if (this._shellCleanup) this._shellCleanup();
    this.destroyPlayer();
  }
}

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
