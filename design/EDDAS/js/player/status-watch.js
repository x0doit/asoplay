/*
 * Плеер слушает состояние сервера по живому соединению (av:status, js/shared/realtime.js): ни «Бэкенд не запущен»,
 * ни «Видео пока не найдено» без повтора. Нет ok при старте (медленный /health) — «Ищем аниме…» и ждём ok до WAIT_MS;
 * источников нет или часть остывает (cooling) — «Ищем серии…» и ждём их до WAIT_MS; потом плашка. И после плашки
 * плеер слушает: пришёл ok — поиск с начала (init), появились источники, которых он ещё не спрашивал (или вернулись из
 * остывания), — поиск по ним; нашёлся — _renderFoundSource заменяет плашку.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as site from "../shared/site.js";
import { state } from "../app/state.js";

// Ждать состояние сервера — дольше остывания источника (60 с), чтобы вернувшийся успел прийти в кадре status
const WAIT_MS = 70_000;

export const statusWatchMethods = {
  /** Подписка на av:status — один раз на плеер; снимает её destroy (_unwatchBackendStatus) */
  _watchBackendStatus() {
    if (this._onStatus) return;
    this._onStatus = e => { this._onBackendStatus(e.detail || {}); };
    document.addEventListener("av:status", this._onStatus);
  },

  /** Снять подписку и ожидание (уход со страницы) */
  _unwatchBackendStatus() {
    if (this._onStatus) document.removeEventListener("av:status", this._onStatus);
    this._onStatus = null;
    clearTimeout(this._statusTimer);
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
