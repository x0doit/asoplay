/*
 * Озвучки плеера: имя и ключ озвучки, выбор при пуске серии, загрузка озвучек серии с повтором при просроченном
 * ключе, свой плеер любимой озвучки в порядке источников, адреса кадров заранее.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as dubNames from "../shared/dub-names.js";
import { prefs } from "../app/state.js";
import { api } from "../app/api.js";
import { sourcePriority } from "./settings.js";

export const dubMethods = {
  /** Имя озвучки в общем виде для сравнения — dubNames.normDubName */
  _normDubName(name) {
    return dubNames.normDubName(name);
  },

  /** Короткое имя озвучки dub — как на кнопке и в окне озвучек: без «Озвучка», «Субтитры», «Оригинал» в начале;
   *  пусто после этого — подпись целиком */
  _shortDubLabel(dub) {
    const label = dub?.label || "";
    return label.replace(/^(Озвучка|Субтитры|Оригинал)\s*/i, "").trim() || label;
  },

  /** Субтитры ли это, а не озвучка: в подписи dub.label есть «субтитры» */
  _isSubDub(dub) {
    return /субтитры/i.test(dub?.label || "");
  },

  /** Ключ озвучки для запоминания: общий вид имени, у субтитров — с приставкой sub:, не длиннее 128 знаков.
   *  Озвучка и субтитры одной команды зовутся одинаково — приставка их разводит; ключи, сохранённые до разделения,
   *  без приставки и значат озвучку */
  _dubKey(dub) {
    const name = this._normDubName(dub?.label);
    return (this._isSubDub(dub) ? `sub:${name}` : name).slice(0, 128);
  },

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
  },

  /** Озвучки серии ep у источника src (api.backendSources по ключу серии): у каждой — подпись, ключ и источник.
   *  Нет ключа или источника — пусто; ответ на устаревший запрос (reqId) — пусто */
  async _loadEpisodeDubsFromSource(src, ep, reqId) {
    const epKey = ep?.yummyKey || ep?.key;
    if (!epKey || !src) return [];
    const list = await api.backendSources(epKey, src);
    if (reqId !== this._reqId) return [];
    return (list || []).map(s => ({ label: s.name, _sourceKey: s.key, _src: src }));
  },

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
  },

  /** Озвучки текущей серии заново, с одним повтором при просроченном ключе: в кэш серии и в currentDubs.
   *  Устаревший запрос или пусто — null, иначе список; сбой загрузки — исключение, как у _loadEpisodeDubs */
  async _reloadCurrentEpisodeDubs(reqId) {
    const ep = this.episodes[this.currentEp];
    const dubs = await this._loadEpisodeDubs(ep, reqId, { retryStale: true });
    if (reqId !== this._reqId || !dubs.length) return null;
    this._dubsCache.set(ep.num, dubs);
    this.currentDubs = dubs;
    return dubs;
  },

  /** Свой плеер любимой озвучки (AniLibria, Dream Cast, Studio Band — dubNames.ownSource): его ищут первым, пока
   *  на тайтле нет озвучки, сохранённой вручную, и во вкладке её не выбирали; иначе пусто */
  _favoriteSource() {
    if (this._sessionDubKey || prefs.getDub(this.malId)) return "";
    return dubNames.ownSource(prefs.getFavoriteDub());
  },

  /** Порядок источников для поиска: общий (sourcePriority), но свой плеер любимой озвучки — первым
   *  (dubNames.sourceFirst) */
  _backendSourcePriority() {
    return dubNames.sourceFirst(sourcePriority(), this._favoriteSource());
  },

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
  },
};
