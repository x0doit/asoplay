/*
 * Источники плеера: найденный источник на странице, свежие ключи серий, другой источник для серии и готовый источник.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $, $$, esc } from "../app/base.js";
import { state } from "../app/state.js";

export const sourceMethods = {
  /** Нарисовать найденный активный источник, один раз: серий у него нет — false, уже нарисован — true. Иначе
   *  строка статуса возвращается на место плашки «не найдено» или «Премьера была …» (источник нашёлся позже), список
   *  серий (_buildEpisodeList), счётчик «N эп.», кнопки плеера и автопереход; затем прогресс с сервера
   *  (_fetchEpisodeProgress), список серий, «Продолжить» и серия для продолжения (_resumeIndex) — в плеер.
   *  Возвращает true */
  _renderFoundSource() {
    const srcData = this._activeSource ? this.sources[`backend:${this._activeSource}`] : null;
    if (!srcData?.episodes?.length) return false;
    if (this._rendered) return true;
    this._rendered = true;
    // A source found after "not found" or after the premiere with no episodes (late titles) needs the status area back.
    const overlay = $("#avPlayerOverlay");
    if (overlay?.querySelector(".unavail, .coming-soon")) overlay.innerHTML = `<span class="ed-spinner spinner" aria-hidden="true"></span><div id="avPlayerStatus"></div>`;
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
      // По ссылке на серию плеер ниже первого экрана: к нему, один раз и если человек сам ещё не листал страницу
      const toPlayer = this._scrollToPlayerOnce && !window.scrollY;
      this._scrollToPlayerOnce = false;
      if (toPlayer) $("#avPlayerCard")?.scrollIntoView({ behavior: "instant", block: "start" });
    });
    return true;
  },

  /** Просрочен ли ключ источника: ошибка со статусом 410 или с текстом «410» */
  _isStaleBackendKeyError(err) {
    return Number(err?.status) === 410 || String(err?.message || "") === "410";
  },

  /** Свежие ключи серий активного источника (discoverBackend с refresh). Нет источника, сбой, ответ устарел
   *  (сменился запрос reqId или источник, ушли со страницы), серий нет или текущей серии в новом списке нет —
   *  false. Иначе новый список серий с той же текущей серией, кэш озвучек сброшен, список перерисован с отметкой
   *  текущей, название серии, счётчик «N эп.» и «Предыдущая»/«Следующая» обновлены (_syncEpisodeNav: новая серия
   *  на открытой странице); true */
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
    this._syncEpisodeNav();
    return true;
  },

  /** Сделать src активным источником со списком серий episodes и текущей серией index: кэш озвучек сброшен,
   *  счётчик «N эп.», список серий с отметкой текущей, строка серии над плеером (номер и название), «Продолжить» и
   *  чат — на эту серию, «Предыдущая» и «Следующая» выключены на краях списка (_syncEpisodeNav). Возвращает
   *  серию */
  _activateSourceForEpisode(src, episodes, index) {
    this._activeSource = src;
    this.episodes = episodes;
    this.currentEp = index;
    this._dubsCache.clear();
    this.renderEpisodes();
    $$("#avEpisodesList .ep-row").forEach((b, idx) => b.classList.toggle("active", idx === this.currentEp));
    const ep = this.episodes[this.currentEp];
    $("#avEpInfo").innerHTML = `<span class="sp-ep-num">${ep.num}</span><span class="sp-ep-title">${esc(ep.name)}</span>`;
    this._resume?.episode(Number(ep.num));
    this._chatEpisode(ep.num);
    this._syncEpisodeNav();
    return ep;
  },

  /** Другой источник для серии episodeNum, по порядку _backendSourcePriority, кроме активного, тех, что сервер не
   *  отдаёт, и тех, что в skip (там пробовать нечего — js/player/fallback.js): серии ищутся (discoverBackend), если
   *  их ещё нет; нужны эта серия и хоть одна озвучка. Ключ просрочен
   *  (410) — источник ищется заново и ещё одна попытка. Нашёлся — он становится активным
   *  (_activateSourceForEpisode), озвучки — в кэш, возврат { ep, dubs }. Запрос устарел или ушли — null; сбой
   *  источника — в консоль и следующий; не подошёл ни один — последний сбой исключением, без сбоев — null */
  async _tryAlternativeSourceForEpisode(episodeNum, reqId, skip = null) {
    const available = new Set(state.backendSources || []);
    let lastError = null;
    for (const src of this._backendSourcePriority()) {
      if (src === this._activeSource || skip?.has(src) || !available.has(src)) continue;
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
  },

  /** Взять готовый источник: активный с сериями — рисуется он (поздний поиск не должен подсунуть другой источник к
   *  уже нарисованным ключам); волна текущего поиска ещё ждёт ответов (_waveOpen) — false, выбор за ней; иначе
   *  лучший с сериями по правилу поиска (_bestReadySource по порядку _backendSourcePriority) становится активным и
   *  рисуется. Возврат — _renderFoundSource, ничего — false */
  _adoptAnyReadySource() {
    // A late discovery must not pair another source with already-rendered keys.
    if (this._activeSource && this.sources[`backend:${this._activeSource}`]?.episodes?.length) {
      return this._renderFoundSource();
    }
    if (this._waveOpen && this._waveOpen === this._discoverySeq) return false;
    const best = this._bestReadySource(this._backendSourcePriority());
    if (!best) return false;
    this._activeSource = best;
    return this._renderFoundSource();
  },
};
