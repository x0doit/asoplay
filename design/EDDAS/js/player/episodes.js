/*
 * Список серий плеера: строки серий с прогрессом и поиском, «Отметить как непросмотренную» с подтверждением.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";
import { $, $$, esc } from "../app/base.js";
import { state, getProgress } from "../app/state.js";
import { syncSkips } from "./skip.js";

export const episodeMethods = {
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
  },

  /** Счётчик «N эп.» и кнопки «Предыдущая» и «Следующая» по списку серий и текущей серии: на краях списка кнопки
   *  выключены; кнопки поверх видео — заново (js/player/skip.js). Зовут показ серии (playEpisode), смену источника
   *  (_activateSourceForEpisode) и свежий список того же источника (_refreshActiveSourceKeys): новая серия на открытой
   *  странице меняет и счётчик, и «Следующую» */
  _syncEpisodeNav() {
    const count = $("#avEpCount"), p = $("#avPrevEp"), n = $("#avNextEp");
    if (count) count.textContent = `${this.episodes.length} эп.`;
    if (p) p.disabled = this.currentEp === 0;
    if (n) n.disabled = this.currentEp === this.episodes.length - 1;
    syncSkips(this);
  },

  /** Окно «Отметить серию N как непросмотренную?» в строке row; прежнее закрывается; в строке без окна — ничего */
  openEpisodeUnwatchConfirm(epNum, row) {
    this.closeEpisodeUnwatchConfirm();
    const pop = $(".ep-unwatch-confirm", row);
    if (!pop) return;
    row.classList.add("confirm-open");
    pop.hidden = false;
    this._unwatchConfirmEp = Number(epNum);
  },

  /** Закрыть открытые окна подтверждения «непросмотренной» в списке серий */
  closeEpisodeUnwatchConfirm() {
    $$("#avEpisodesList .ep-row.confirm-open").forEach(row => {
      row.classList.remove("confirm-open");
      const pop = $(".ep-unwatch-confirm", row);
      if (pop) pop.hidden = true;
    });
    this._unwatchConfirmEp = null;
  },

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
  },
};
