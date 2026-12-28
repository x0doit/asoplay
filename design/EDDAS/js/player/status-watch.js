/*
 * Плеер слушает состояние сервера по живому соединению (av:status, js/shared/realtime.js): ни «Бэкенд не запущен»,
 * ни «Видео пока не найдено» без повтора. Нет ok при старте (медленный /health) — «Ищем аниме…» и ждём ok до WAIT_MS;
 * источников нет или часть остывает (cooling) — «Ищем серии…» и ждём их до WAIT_MS; потом плашка. И после плашки
 * плеер слушает: пришёл ok — поиск с начала (init), появились источники, которых он ещё не спрашивал (или вернулись из
 * остывания), — поиск по ним; нашёлся — _renderFoundSource заменяет плашку. Страница подписана на свой тайтл: кадр
 * episodes (сервер нашёл новую серию, core/functions/new_episodes.py) — список серий перечитывается, если этой серии в
 * нём ещё нет: только на экране и через случайные 0–60 с, чтобы открытые страницы не пошли к источнику разом.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as realtime from "../shared/realtime.js";
import * as site from "../shared/site.js";
import { $ } from "../app/base.js";
import { state } from "../app/state.js";

// Ждать состояние сервера — дольше остывания источника (60 с), чтобы вернувшийся успел прийти в кадре status
const WAIT_MS = 70_000;
// Новая серия: перечитать список через случайные 0–EPISODES_SPREAD_MS
const EPISODES_SPREAD_MS = 60_000;

export const statusWatchMethods = {
  /** Подписка на av:status и av:episodes, ключ тайтла на сервере — один раз на плеер; снимает их destroy
   *  (_unwatchBackendStatus) */
  _watchBackendStatus() {
    if (this._onStatus) return;
    this._onStatus = e => { this._onBackendStatus(e.detail || {}); };
    this._onEpisodes = e => { this._onNewEpisode(e.detail || {}); };
    this._onShown = () => this._planEpisodes();
    document.addEventListener("av:status", this._onStatus);
    document.addEventListener("av:episodes", this._onEpisodes);
    document.addEventListener("visibilitychange", this._onShown);
    this._watchObjects();
  },

  /** Снять подписки и ожидания (уход со страницы) */
  _unwatchBackendStatus() {
    if (this._onStatus) document.removeEventListener("av:status", this._onStatus);
    if (this._onEpisodes) document.removeEventListener("av:episodes", this._onEpisodes);
    if (this._onShown) document.removeEventListener("visibilitychange", this._onShown);
    this._onStatus = this._onEpisodes = this._onShown = null;
    clearTimeout(this._statusTimer);
    clearTimeout(this._episodesTimer);
    this._watchObjects();
  },

  /** Ключи живых кадров страницы на сервере: тайтл (кадр episodes) и ветка чата серии objects; ушли со страницы —
   *  ни одного */
  _watchObjects(objects = []) {
    realtime.watchComments(this.destroyed ? [] : [`asoplay:anime:${this.malId}`, ...objects]);
  },

  /** Кадр episodes: у тайтла этой страницы вышла серия episode. Она уже в списке — ничего; иначе список перечитается
   *  (_planEpisodes) */
  _onNewEpisode({ mal_id, episode }) {
    const n = Number(episode);
    if (this.destroyed || Number(mal_id) !== Number(this.malId) || !(n > 0)) return;
    if (this.episodes.some(e => Number(e.num) === n)) return;
    this._episodesDue = Math.max(this._episodesDue || 0, n);
    this._planEpisodes();
  },

  /** Перечитать серии через случайные 0–EPISODES_SPREAD_MS, только на экране: скрытая вкладка ждёт, пока её покажут */
  _planEpisodes() {
    if (!this._episodesDue || this._episodesTimer || document.visibilityState !== "visible") return;
    this._episodesTimer = setTimeout(() => {
      this._episodesTimer = null;
      this._takeNewEpisodes();
    }, Math.random() * EPISODES_SPREAD_MS);
  },

  /** Перечитать серии ради новой. Ушли, вкладку спрятали (подождёт показа) или серия уже есть — ничего. Список
   *  нарисован — свежий список того же источника (_refreshActiveSourceKeys); плашка «Серий пока нет», «Премьера
   *  была …» или «не найдено» — поиск с начала (init), как по нулю отсчёта; поиск ещё идёт, закрыт (_gated) или
   *  тайтл скрыт — ничего: идущий поиск возьмёт свежий список сам */
  async _takeNewEpisodes() {
    const n = this._episodesDue;
    if (this.destroyed || !n || document.visibilityState !== "visible") return;
    this._episodesDue = 0;
    if (this.episodes.some(e => Number(e.num) === n)) return;
    if (this._rendered) { await this._refreshActiveSourceKeys(this._reqId); return; }
    const ov = $("#avPlayerOverlay");
    if (this._gated || site.isHidden(this.malId) || !ov?.querySelector(".unavail, .coming-soon")) return;
    ov.innerHTML = `<span class="ed-spinner spinner" aria-hidden="true"></span><div id="avPlayerStatus"></div>`;
    await this.init();
  },

  /** Ждать состояние сервера: kind — "backend" (при старте нет ok) или "sources" (источников нет или часть
   *  остывает); строка статуса; через WAIT_MS — verdict (плашка), если ждём всё ещё этого */
  _waitForStatus(kind, verdict) {
    this._statusWait = kind;
    this.status(kind === "backend" ? "Ищем аниме…" : "Ищем серии…");
    clearTimeout(this._statusTimer);
    this._statusTimer = setTimeout(() => {
      if (this.destroyed || this._statusWait !== kind) return;
      this._statusWait = null;
      verdict();
    }, WAIT_MS);
  },

  /** Ждать ли источников вместо плашки «не найдено»: у сервера их нет совсем или часть остывает (cooling) */
  _sourcesMayCome() {
    return !(state.backendSources || []).length || (state.backendCooling || []).length > 0;
  },

  /** Кадр состояния сервера. Без ok, ушли со страницы, поиск закрыт (_gated: «Скоро», клип) или тайтл скрыт — ничего.
   *  Старт был без ok (_backendWaiting) — поиск с начала (init). Иначе, пока источник не нарисован, — поиск у
   *  источников сервера, которых плеер ещё не спрашивал, по порядку _backendSourcePriority, каждый — один раз за кадр;
   *  нашёлся — он рисуется (_adoptAnyReadySource), ожидание снимается. Кадр пришёл, пока поиск идёт, — после него ещё
   *  один проход по новым источникам. Сначала — пауза в микрозадачу: state кадром обновляет слушатель app.js
   *  (applyBackendStatus), и порядок, в котором повешены слушатели, тут не важен */
  async _onBackendStatus({ ok }) {
    await null;
    if (!ok || this.destroyed || this._gated || site.isHidden(this.malId)) return;
    if (this._backendWaiting) {
      this._backendWaiting = false;
      this._statusWait = null;
      clearTimeout(this._statusTimer);
      await this.init();
      return;
    }
    if (this._rendered) return;
    if (this._statusBusy) { this._statusAgain = true; return; }
    this._statusBusy = true;
    try {
      do {
        this._statusAgain = false;
        const available = new Set(state.backendSources || []);
        const fresh = this._backendSourcePriority().filter(s => available.has(s) && !this._askedSources.has(s));
        for (const src of fresh) {  // снимок: проход конечен, даже если источник не отметится спрошенным
          if (this.destroyed || this._rendered) return;
          await this.discoverBackend(src).catch(() => false);
          if (this.destroyed) return;
          if (this._adoptAnyReadySource()) {
            this._statusWait = null;
            clearTimeout(this._statusTimer);
            return;
          }
        }
      } while (this._statusAgain);
    } finally {
      this._statusBusy = false;
    }
  },
};
