/*
 * Прогресс в строках списка серий: заново из строк сервера, одна строка, новая точка серии с отметкой прежних,
 * перечитывание по своему прогрессу из другой вкладки.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $, $$ } from "../app/base.js";
import { state, getProgress } from "../app/state.js";
import * as realtime from "../shared/realtime.js";

export const episodeRowMethods = {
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
  },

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
  },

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
  },

  /** Свой прогресс тайтла сменился в другой вкладке или перечитан после обрыва связи (кадр «personal», js/app/anime-
   *  shell.js): серии заново с сервера той же функцией, что при открытии (_fetchEpisodeProgress), список серий и
   *  «Продолжить с» у текущей серии — по ним. Серию не переключает и не перематывает. Гостю, до первого списка серий
   *  и пока плеер играет этот тайтл (realtime.watchingNow — presenceWatching, js/app.js) — ничего: точка играющей
   *  вкладки свежее */
  async _rereadEpisodeProgress() {
    const playing = () => Number(realtime.watchingNow()?.mal_id || 0) === Number(this.malId);
    if (!state.user || this.destroyed || !$("#avEpisodesList .ep-row") || playing()) return;
    await this._fetchEpisodeProgress();
    if (this.destroyed || playing()) return;
    this.closeEpisodeUnwatchConfirm();
    this.renderEpisodes();
    this._offerResume(this.currentEp);
  },
};
