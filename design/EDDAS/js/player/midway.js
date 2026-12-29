/*
 * Переход к другому плееру посреди серии (H2.1). Наш кадр второй раз за 10 минут просит пересоздать его
 * (js/player/frame-reload.js): одно пересоздание со свежими ссылками не помогло. Зритель хотел показ, вкладка видна и
 * есть куда — переход (js/player/fallback.js, _fallbackNext) с той же секунды, сначала к плеерам, которые умеют
 * перематывать (наш кадр, Kodik). Новому кадру — перемотка и пуск (_resumePlay): нашему — после frame-ready, Kodik —
 * после загрузки (его API: пуск и отложенная перемотка). Плашка: «Переключили на «…» с m:ss»; плеер без перемотки —
 * ««…» — с начала (вы были на m:ss)». Вкладка скрыта — прежний путь (пересоздание или отказ), а переход — когда
 * зритель вернётся, если видео так и не пошло. Пробовать больше нечего — «Не получилось продолжить с m:ss» и
 * «Повторить»: серия заново по выбору зрителя с той же секунды. Сохранённый выбор зрителя не меняется.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { state } from "../app/state.js";
import { clock } from "./resume.js";

// Плашка перехода с той же секунды — столько; «с начала» — дольше: в ней есть что прочитать
const SWITCH_NOTICE_MS = 3000;
const FROM_START_MS = 6000;
// Kodik слушает своё API после загрузки документа — перемотка и пуск через столько после load
export const KODIK_SETTLE_MS = 300;

/** Как перематывается плеер по адресу url: "kodik" — API Kodik (kodikplayer.com, путь серии), "frame" — наш чистый
 *  кадр (CVH: …yummyani.me/…/iframeCVH.html; VK: обёртка iframevk(.html) или vk.com, vk.ru, vkvideo.ru, vkvideo.com
 *  с /video_ext.php), иначе null. Те же правила, что у сервера (core/modules/player/routes.py frame, cvh.py,
 *  core/functions/player_hosts.py; Sibnet не в счёт — его срезают, ВЛ-47 а), — только для порядка кандидатов: что
 *  плеер умеет на самом деле, скажут frame-ready и Kodik */
export function seekKindOf(url) {
  let u;
  try { u = new URL(String(url || "").replace(/^\/\//, "https://")); } catch (_) { return null; }
  const host = u.hostname.toLowerCase(), path = u.pathname, last = path.split("/").pop().toLowerCase();
  if (/(\.|^)kodikplayer\.com$/.test(host) && /^\/(uv|video|seria|episode|season|serial)\//i.test(path)) return "kodik";
  if (host.endsWith("yummyani.me") && path.endsWith("/iframeCVH.html")) return "frame";
  if (last === "iframevk.html" || last === "iframevk") return "frame";
  if (/(^|\.)(vk\.com|vk\.ru|vkvideo\.ru|vkvideo\.com)$/.test(host) && path.endsWith("/video_ext.php")) return "frame";
  return null;
}

/** Новый кадр плеера player после перехода: запомнить секунду at для перемотки (_midwayReady — по frame-ready нашего
 *  кадра), а у Kodik — перемотка и пуск после загрузки документа */
export function armMidwayResume(player, at) {
  const frame = player._iframeEl;
  player._midwayResume = { at, frame, src: player._frameSrc() };
  if (player._seekKind !== "kodik") return;
  frame?.addEventListener?.("load", () => setTimeout(() => player._midwayReady(), KODIK_SETTLE_MS), { once: true });
}

export const midwayMethods = {
  /** Вторая просьба кадра за 10 минут (js/player/frame-reload.js): переход с секунды at, если зритель хотел показ
   *  (play), вкладка видна и есть куда — другая озвучка серии без неудачи или источник, где ещё не искали; тогда
   *  true. Вкладка скрыта — переход ждёт зрителя (_midwayOnVisible), а сейчас false; не хотел показ, некуда или ушли
   *  со страницы — false: прежний путь */
  _midwaySwitch(at, play) {
    const ep = this.episodes[this.currentEp];
    if (!play || !ep || this.destroyed) return false;
    const st = this._fallbackState(ep.num);
    const dubs = this.currentDubs || [];
    const free = dubs.some((d, i) => i !== this.currentDubIdx && !st.failed.has(this._fallbackKey(d)));
    const other = (state.backendSources || []).some(s => s !== this._activeSource && !st.sources.has(s));
    if (!free && !other) return false;
    if (document.visibilityState === "hidden") {
      this._midwayLater = { at, reqId: this._reqId, num: ep.num, src: this._frameSrc() };
      if (!this._midwayVisible) {
        this._midwayVisible = () => {
          if (this.destroyed) document.removeEventListener("visibilitychange", this._midwayVisible);
          else this._midwayOnVisible();
        };
        document.addEventListener("visibilitychange", this._midwayVisible);
      }
      return false;
    }
    this._midwayGo(at);
    return true;
  },

  /** Зритель вернулся на вкладку: отложенный переход — если та же серия и тот же кадр, а видео так и не пошло
   *  (_playing: наш кадр шлёт play, когда показ вернулся) */
  _midwayOnVisible() {
    const later = this._midwayLater;
    if (!later || document.visibilityState === "hidden") return;
    this._midwayLater = null;
    const ep = this.episodes[this.currentEp];
    if (later.reqId !== this._reqId || ep?.num !== later.num || this._frameSrc() !== later.src || this._playing) return;
    this._midwayGo(later.at);
  },

  /** Переход с секунды at: режим «посреди серии» (st.at) у переходов серии — кандидаты с перемоткой первыми, плашка
   *  с m:ss, в конце — «Не получилось продолжить»; кадр, что не играет, — в _fallbackSrc: его поздняя ошибка не в
   *  счёт */
  _midwayGo(at) {
    const st = this._fallbackState(this.episodes[this.currentEp].num);
    st.at = at;
    this._fallbackSrc = this._frameSrc();
    this._fallbackNext();
  },

  /** Плашка перехода к озвучке target с секунды at: плеер перематывает (наш кадр сказал seek, Kodik) — «Переключили
   *  на «…» с m:ss», иначе ««…» — с начала (вы были на m:ss)»; без позиции (at ≤ 0) — без времени, как в H2 */
  _midwayPlate(target, at) {
    // _seekKind здесь обычно уже верен: кадр библиотеки говорит ready, разбирая документ, страница отвечает портом,
    // как только библиотека загружена (её берут вместе с кадром, warmRemote), а плашка — через паузу после load. Не
    // успела — плашка скажет «с начала», а кадр на ready всё же перемотает (_midwayReady)
    const name = this._shortDubLabel(target), known = at > 0;
    if (this._seekKind) {
      this._flashPlayerNotice(`Переключили на «${name}»${known ? ` с ${clock(at)}` : ""}`, false, SWITCH_NOTICE_MS);
    } else {
      this._flashPlayerNotice(`«${name}» — с начала${known ? ` (вы были на ${clock(at)})` : ""}`, false, FROM_START_MS);
    }
  },

  /** Кадр после перехода готов (frame-ready нашего кадра, загрузка Kodik): перемотка к секунде и пуск. Кадр уже другой
   *  (зритель сменил серию или плеер) или перематывать нечем — ничего */
  _midwayReady() {
    const r = this._midwayResume;
    if (!r || this._iframeEl !== r.frame || this._frameSrc() !== r.src || !this._seekKind) return;
    this._midwayResume = null;
    this._resumePlay(r.at, { play: true });
  },

  /** Пробовать больше нечего: «Не получилось продолжить с m:ss» и «Повторить» — переходы серии с чистого листа, серия
   *  заново по выбору зрителя (playEpisode) новым окном кадра (reload: сломанный кадр с тем же адресом иначе не
   *  загрузится заново) и перемотка к той же секунде. Ушли со страницы — ничего */
  _midwayGiveUp() {
    const at = this._fallback?.at;
    if (this.destroyed || at == null) return;
    this.status(`Не получилось продолжить с ${clock(at)}`, { retry: async () => {
      this._fallback = null;
      const num = this.episodes[this.currentEp]?.num;
      const loading = this.playEpisode(this.currentEp, { reload: true });
      // Вид плеера выключен — кадр ошибки player_off этой загрузки серии (_reqId) уведёт дальше с той же секунды
      // (js/player/kinds.js, _offAt)
      this._retryAt = { at, reqId: this._reqId };
      await loading;
      if (!this.destroyed && this._iframeEl && this.episodes[this.currentEp]?.num === num) armMidwayResume(this, at);
    } });
  },
};
