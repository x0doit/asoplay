/*
 * Прогресс просмотра в плеере: прогресс серий с сервера, серия для продолжения, досмотр и доля просмотра, точка
 * просмотра и отметка досмотра серии.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";
import * as realtime from "../shared/realtime.js";
import { BACKEND } from "../app/base.js";
import { parseEpDurationMin } from "../app/text.js";
import { state, saveProgress, ensureWatchEntry, getWatch, getProgress } from "../app/state.js";
import { fetchJson } from "../app/api.js";
import { syncSkips } from "./skip.js";

export const progressMethods = {
  /** Прогресс серий тайтла с сервера (GET /account/progress/{id}, 4 с) — в _epProgress: номер → дальняя точка,
   *  длительность и где остановился; карта меняется целиком, когда пришёл ответ. Гостю — пусто; сбой — прежняя
   *  карта (при открытии — пустая, просто без подсветки) */
  async _fetchEpisodeProgress() {
    const fresh = new Map();  // num → { seconds (дальняя точка), duration, last (где остановился) }
    if (!state.user) { this._epProgress = fresh; return; }
    try {
      const list = await fetchJson(`${BACKEND}/account/progress/${this.malId}`,
                                   { timeout: 4000, credentials: "include" });
      for (const row of (list || [])) {
        fresh.set(Number(row.episode_num), {
          seconds: Number(row.seconds || 0),
          duration: Number(row.duration || 0),
          last: Number(row.last_seconds ?? row.seconds ?? 0),
        });
      }
      this._epProgress = fresh;
    } catch (_) { this._epProgress ??= fresh; /* не критично — покраска просто не применится */ }
  },

  /** С какой серии начать, номер в списке. ?ep=N в адресе (ссылка ветки комментариев серии) — эта серия, чат откроется
   *  сам, страница один раз прокрутится к плееру (_renderFoundSource); с chat=0 (ссылка «Поделиться») — так же, но без
   *  чата; ?ep и chat из адреса убираются. Иначе серия, которую смотрела эта вкладка. Иначе по истории: последняя серия
   *  досмотрена (92% или последние 90 секунд) — следующая, иначе та же, чтобы продолжить с места паузы; следующей нет —
   *  та же; истории нет или серии нет в списке — первая */
  _resumeIndex() {
    // ?ep=N — ссылка ветки комментариев серии (уведомление об ответе): эта серия и открытый чат; ?ep=N&chat=0 —
    // ссылка «Поделиться» (core/api/sections/repost.py): друг идёт смотреть, чат серии ему — спойлеры
    const params = new URLSearchParams(location.search);
    const askedEp = Number(params.get("ep") || 0);
    if (askedEp) {
      const quiet = params.get("chat") === "0";
      params.delete("ep");
      params.delete("chat");
      history.replaceState(history.state, "", location.pathname + (params.size ? `?${params}` : "") + location.hash);
      const askedIdx = this.episodes.findIndex(e => Number(e.num) === askedEp);
      if (askedIdx >= 0) { this._openChatOnce = !quiet; this._scrollToPlayerOnce = true; return askedIdx; }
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
  },

  /** Досмотрена ли серия по записи прогресса: длительность есть и точка (seconds, иначе time) — не меньше 92% или
   *  в последних 90 секундах */
  _progressDone(entry) {
    const seconds = Number(entry?.seconds ?? entry?.time ?? 0);
    const duration = Number(entry?.duration || 0);
    return duration > 0
      && (seconds >= duration * 0.92 || seconds >= Math.max(0, duration - 90));
  },

  /** Доля просмотра серии в процентах — точка (seconds, иначе time) от длительности, не больше 100; без
   *  длительности — 0 */
  _episodeProgressPct(entry) {
    const seconds = Number(entry?.seconds ?? entry?.time ?? 0);
    const duration = Number(entry?.duration || 0);
    return duration > 0 ? Math.min(100, (seconds / duration) * 100) : 0;
  },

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
  },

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
  },

  /** Точка просмотра серии epNum — сюда сходятся сигналы всех плееров. Без номера или без позиции — ничего. Кнопки
   *  поверх видео сверяются с позицией (js/player/skip.js). Первый сигнал и первый после полутора минут тишины —
   *  «смотрит» для друзей сразу (realtime.refreshWatching); вошедшему без записи в истории — запись тайтла (название,
   *  обложка, всего серий); позиция — в хранилище аккаунта и в прогресс списка (_applyEpisodeProgress,
   *  renderOnAnyChange — туда же). Вошедшему — событие прогресса на сервер не чаще раза в 30 с, с forceEvent — сразу */
  _recordProgressPoint(epNum, seconds, duration, { renderOnAnyChange = false, forceEvent = false } = {}) {
    if (!epNum || seconds <= 0) return;
    syncSkips(this);
    // Сюда сходятся сигналы всех плееров: по ним «смотрит» в присутствии на AsoPlay. После полутора минут тишины
    // (presenceWatching в js/app.js) оно погашено — первый сигнал возвращает его сразу, а не на сверке раз в 15 с
    const quiet = !this._lastPlaybackAt || Date.now() - this._lastPlaybackAt > 90_000;
    this._lastPlaybackAt = Date.now();
    if (quiet) realtime.refreshWatching();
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
  },

  /** Отметить текущую серию досмотренной. Длительность больше 30 с и позиция известны — только у конца (92% или
   *  последние tail секунд: по умолчанию 90, у кнопки «Следующая серия» — 150, js/player/skip.js), точка — до конца
   *  серии; иначе с allowEndedSignal (по умолчанию нет) и после сигнала плеера — по длительности плеера, а без неё —
   *  по длительности серии из сведений, если позиция была. Иначе и без номера серии — false. Повтор для той же
   *  серии — true без записи; запись — с перерисовкой списка и событием сразу; true */
  _recordCurrentEpisodeComplete({ allowEndedSignal = false, tail = 90 } = {}) {
    const epNum = this.episodes[this.currentEp]?.num;
    if (!epNum) return false;
    const knownDur = Math.floor(Number(this._duration || 0));
    const knownTime = Math.floor(Number(this._lastTime || 0));
    let dur = knownDur;
    let secs = knownTime;

    if (knownDur > 30 && knownTime > 0) {
      const nearEnd = knownTime >= knownDur * 0.92 || knownTime >= Math.max(0, knownDur - tail);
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
  },
};
