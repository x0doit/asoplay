/*
 * Окна вместо видео: «Скоро» с отсчётом (до премьеры, после неё без серий, без даты), «Видео недоступно» по
 * требованию правообладателя, кнопка «Не работает» и «Видео пока не найдено».
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";
import { _plural } from "../account/ui.js";
import * as site from "../shared/site.js";
import { $, esc, uniq, errorPage } from "../app/base.js";

// Подписи клеток отсчёта — по числу в клетке (_plural): 1 день, 2–4 дня, 5 и больше, а также 11–19 — дней
const UNITS = { d: ["день", "дня", "дней"], h: ["час", "часа", "часов"], m: ["минута", "минуты", "минут"],
                s: ["секунда", "секунды", "секунд"] };

export const gateMethods = {
  /** Окно вместо плеера по премьере (_premiere) или { kind: "noeps" }. Нет места плеера — ничего.
   *  - ahead со временем эфира — «До выхода осталось» по секундам и дата со временем в поясе зрителя; без часа —
   *    отсчёт в днях и дата по Токио. Подпись клетки — по её числу (UNITS). Дошёл до нуля — снова слой статуса и
   *    init: дата уже прошла, и он ищет серии («Ищем серии…»); ушли со страницы — отсчёт останавливается;
   *  - passed (серий не нашлось) — «Премьера была {дата}» и «Серий пока нет»;
   *  - noeps (источник узнал тайтл, а серий не дал) — «Серий пока нет»;
   *  - none — «Аниме анонсировано», дата премьеры не объявлена.
   *  Список серий — «Серий пока нет», до премьеры (ahead, none) — с «Аниме ещё не вышло» */
  renderComingSoon(premiere) {
    const ov = $("#avPlayerOverlay");
    if (!ov) return;
    const kind = premiere?.kind || "none";
    const day = at => at.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Tokyo" });
    const cell = k => `<div class="ct-cell"><span class="ct-num" data-k="${k}">—</span>`
      + `<span class="ct-lbl" data-l="${k}">${UNITS[k][2]}</span></div>`;
    const timer = () => premiere.timed ? ["d", "h", "m", "s"].map(cell).join('<div class="ct-sep">:</div>') : cell("d");
    const when = () => premiere.timed
      ? premiere.at.toLocaleString("ru-RU", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })
      : day(premiere.at);
    const body = {
      ahead: () => `<div class="coming-title">До выхода осталось</div>
        <div class="coming-timer" id="avCountdown">${timer()}</div><div class="coming-date">${when()}</div>`,
      passed: () => `<div class="coming-title">Премьера была ${day(premiere.at)}</div><div class="coming-date">Серий пока нет</div>`,
      noeps: () => `<div class="coming-title">Серий пока нет</div>`,
      none: () => `<div class="coming-title">Аниме анонсировано</div>
        <div class="coming-date">Дата премьеры пока не объявлена. Серии появятся здесь, когда аниме начнёт выходить.</div>`,
    }[kind];
    ov.innerHTML = `<div class="coming-soon">${body()}</div>`;
    ov.classList.remove("hide");
    const before = kind === "ahead" || kind === "none";
    $("#avEpisodesList").innerHTML = errorPage({ title: "Серий пока нет", message: before ? "Аниме ещё не вышло." : "",
                                                 icon: "fas fa-hourglass-half" });
    if (kind !== "ahead") return;
    const tick = () => {
      if (this.destroyed) { clearInterval(this._countdownInt); return; }
      const diff = premiere.at.getTime() - Date.now();
      if (diff <= 0) {
        clearInterval(this._countdownInt);
        // Премьера наступила: снова слой статуса — init увидит прошедшую дату и станет искать серии
        ov.innerHTML = `<span class="ed-spinner spinner" aria-hidden="true"></span><div id="avPlayerStatus"></div>`;
        this.init();
        return;
      }
      const c = $("#avCountdown");
      if (!c) return;
      // Число клетки k (часы, минуты и секунды — двумя цифрами) и подпись по нему; клетки нет — ничего
      const put = (k, n) => {
        const num = c.querySelector(`[data-k="${k}"]`), label = c.querySelector(`[data-l="${k}"]`);
        if (num) num.textContent = k === "d" ? String(n) : String(n).padStart(2, "0");
        if (label) label.textContent = _plural(n, UNITS[k]);
      };
      // Без часа — целые дни до начала дня премьеры по Токио: «0 дней» накануне было бы неправдой
      put("d", premiere.timed ? Math.floor(diff / 86400000) : Math.ceil(diff / 86400000));
      put("h", Math.floor((diff % 86400000) / 3600000));
      put("m", Math.floor((diff % 3600000) / 60000));
      put("s", Math.floor((diff % 60000) / 1000));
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

  /** Кнопка «Поделиться» в подвале плеера — один раз (нет её — ничего): серия, что сейчас в плеере, пока серий нет
   *  или номер не целый — тайтл. У скрытого тайтла кнопки нет, как и «Не работает» */
  _bindRepost() {
    const btn = $("#avRepostEpBtn");
    if (!btn || btn._bound) return;
    btn._bound = true;
    btn.hidden = site.isHidden(this.malId);
    btn.addEventListener("click", () => {
      const num = Number(this.episodes?.[this.currentEp]?.num);
      account.openRepost({ malId: this.malId, ep: Number.isInteger(num) && num > 0 ? num : 0 });
    });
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
   *  аниме…». Без msg, когда все поиски у источников упали (_searchFailed), — «Видео не загрузилось» и «Источники
   *  сейчас не отвечают.». Ссылка «Искать в DuckDuckGo» — по русскому, английскому и японскому названиям со словами
   *  «смотреть онлайн». Список серий — «Источник не найден», при сбое поиска — «Серии не загрузились». Свой экран
   *  снят (_dropOwnScreen): «Свернуть» нашего кадра под окном не видно. Нет места плеера — ничего */
  renderUnavailable(msg, sub = "") {
    const failed = !msg && this._searchFailed === true;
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
        <div class="unavail-title">${msg ? esc(msg) : failed ? "Видео не загрузилось" : "Видео пока не найдено"}</div>
        <div class="unavail-sub">${sub ? esc(sub) : failed ? "Источники сейчас не отвечают." : "Ни один источник не отдаёт это аниме. Попробуйте найти его через поиск."}</div>
        <div class="unavail-links">
          <a href="${esc(ddg)}" target="_blank" rel="noopener" class="ed-btn ed-btn--secondary unavail-ddg">
            <i class="fas fa-magnifying-glass" aria-hidden="true"></i>Искать в DuckDuckGo
          </a>
        </div>
      </div>`;
    ov.classList.remove("hide");
    this._dropOwnScreen();
    $("#avEpisodesList").innerHTML = errorPage(failed
      ? { title: "Серии не загрузились", message: "Источники сейчас не отвечают.", icon: "fas fa-video-slash" }
      : { title: "Источник не найден", message: "Серии появятся, когда аниме добавят в источники.", icon: "fas fa-video-slash" });
  },
};
