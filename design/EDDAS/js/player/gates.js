/*
 * Окна вместо видео: «Скоро» с отсчётом, «Видео недоступно» по требованию правообладателя, кнопка «Не работает» и
 * «Видео пока не найдено».
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";
import * as site from "../shared/site.js";
import { $, esc, uniq, errorPage } from "../app/base.js";

export const gateMethods = {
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
  },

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
  },

  /** Кнопка «Не работает» — с первой секунды, один раз (нет её — ничего): жалоба нужнее всего, когда видео так и
   *  не нашлось. Жалоба уходит с тем, что сейчас в плеере (_reportContext); у скрытого тайтла кнопки нет —
   *  жаловаться не на что */
  _bindReport() {
    const report = $("#avReportBtn");
    if (!report || report._bound) return;
    report._bound = true;
    report.hidden = site.isHidden(this.malId);
    report.addEventListener("click", () => account.openVideoReport(this._reportContext()));
  },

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
  },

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
  },
};
