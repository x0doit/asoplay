/*
 * Сторож тишины у Kodik. Кадр Kodik сам об ошибке не говорит: зависший так и стоит, пока зритель не сменит озвучку.
 * Его сообщения kodik_player_* страница уже слушает (js/player/autonext.js), и по ним видно, хочет ли зритель показ и
 * идёт ли время видео:
 * - часы взводятся, когда зритель хочет показ: kodik_player_play или наше «играть» (js/player/controls.js);
 * - часы стоят на паузе, в конце серии, пока вкладка скрыта, без сети и на рекламе (kodik_player_advert_* до
 *   kodik_player_advert_ended, не дольше QUIET_AD_MS); пошли снова — отсчёт с нуля;
 * - отсчёт с нуля и тогда, когда время видео выросло (kodik_player_time_update), и после перемотки;
 * - предел тишины — QUIET_START_MS, пока видео в этом кадре не шло, и QUIET_MID_MS после этого или после перемотки.
 * Тишина дошла до предела: видео не шло — переход, как после кадра ошибки (js/player/fallback.js); шло — с той же
 * секунды (js/player/midway.js). Один переход на кадр, на серию — не больше LIMIT, как у кадра ошибки. Переходить
 * некуда — Kodik остаётся; переход не нашёл плеера и у других источников — тоже (_silenceKeep): «Видео пока не
 * найдено» из-за тишины не показываем.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { state } from "../app/state.js";
import { LIMIT } from "./fallback.js";

// Пределы тишины. Замер 23.12 (3 прогона, 2149 пар сообщений): при показе time_update приходит раз в ~1,06 с, самый
// долгий разрыв — 1,15 с; первый time_update — до 2,1 с после play; после перемотки показ дальше через 1,1–1,3 с, а
// 05.11 однажды через 15 с. Предел — не меньше двойного законного разрыва и не меньше 20 с
const QUIET_START_MS = 20_000;
const QUIET_MID_MS = 30_000;
// Реклама держит часы не дольше: её конец может и не прийти
const QUIET_AD_MS = 180_000;
// Шаг часов
const QUIET_TICK_MS = 1000;

/** Сторож нового кадра: зритель показ не просил (want), видео не шло (played), предел короткий (long), времени
 *  видео нет (last), тишины нет (quiet, мс), шага часов не было (tick), рекламы нет (ad), перехода не было (fired) */
export function silenceFresh() {
  return { want: false, played: false, long: false, last: null, quiet: 0, tick: 0, ad: 0, fired: false };
}

/** Сообщение Kodik key со значением value в момент now — в сторож s: play — зритель хочет показ, отсчёт с нуля; pause
 *  и video_ended — не хочет; seek — отсчёт с нуля и предел длинный; time_update — время видео, выросло — видео шло,
 *  отсчёт с нуля и предел длинный; advert_* — реклама с now, advert_ended — её конец и отсчёт с нуля. Отсчёт с нуля —
 *  с самого сообщения, а не с прошлого шага часов */
export function silenceSignal(s, key, value, now) {
  const restart = fields => Object.assign(s, fields, { quiet: 0, tick: now });
  if (key === "kodik_player_play") restart({ want: true });
  else if (key === "kodik_player_pause" || key === "kodik_player_video_ended") s.want = false;
  else if (key === "kodik_player_seek") restart({ long: true });
  else if (key === "kodik_player_time_update" && typeof value === "number") {
    if (s.last != null && value > s.last) restart({ played: true, long: true });
    s.last = value;
  } else if (key === "kodik_player_advert_ended") restart({ ad: 0 });
  else if (key.startsWith("kodik_player_advert_")) s.ad = now;
}

/** Шаг часов сторожа s в момент now; hidden — вкладка скрыта, offline — нет сети. Часы стоят — тишина с нуля; идут — к
 *  ней прибавляется время с прошлого шага, но не больше двух шагов: компьютер спал — это не тишина. true — тишина
 *  дошла до предела */
export function silenceTick(s, now, hidden, offline) {
  const step = s.tick ? Math.min(Math.max(0, now - s.tick), 2 * QUIET_TICK_MS) : 0;
  s.tick = now;
  if (!s.want || hidden || offline || (s.ad && now - s.ad < QUIET_AD_MS)) {
    s.quiet = 0;
    return false;
  }
  s.quiet += step;
  return s.quiet >= (s.long ? QUIET_MID_MS : QUIET_START_MS);
}

export const silenceMethods = {
  /** Сторож кадра в окне плеера: новый кадр получает новый (createIframe снимает прежний, js/player/frame.js). Кадра
   *  нет или он не Kodik — null */
  _silenceNow() {
    if (!this._iframeEl || !this._frameIsKodik) return null;
    this._silence ??= silenceFresh();
    return this._silence;
  },

  /** Сообщение кадра d (js/player/autonext.js, только от кадра плеера): сообщение Kodik — в сторож кадра, и часы идут
   *  с шагом QUIET_TICK_MS, пока плеер на странице */
  _silenceSignal(d) {
    const key = typeof d.key === "string" ? d.key : "";
    const s = key.startsWith("kodik_player_") ? this._silenceNow() : null;
    if (!s) return;
    silenceSignal(s, key, d.value, Date.now());
    this._silenceInt ??= setInterval(() => this._silenceTick(), QUIET_TICK_MS);
  },

  /** Наша страница послала Kodik «играть» (js/player/controls.js): зритель хочет показ — часы взведены */
  _silenceWant() {
    this._silenceSignal({ key: "kodik_player_play" });
  },

  /** Шаг часов: тишина в кадре дошла до предела — переход (_silenceGo), один на кадр. Ушли со страницы, кадра нет или
   *  он не Kodik — ничего */
  _silenceTick() {
    const s = this._silence;
    if (this.destroyed || !s || s.fired || !this._iframeEl || !this._frameIsKodik) return;
    if (!silenceTick(s, Date.now(), document.visibilityState === "hidden", navigator.onLine === false)) return;
    s.fired = true;
    this._silenceGo(s);
  },

  /** Тишина в кадре со сторожем s. Переход — если есть куда (другая озвучка серии без неудачи или источник, где ещё не
   *  искали, как в js/player/midway.js) и переходов в серии меньше LIMIT, иначе Kodik остаётся. Видео в кадре шло — с
   *  той же секунды (_midwayGo), не шло — как после кадра ошибки (_fallbackNext). Что было до перехода, переходы серии
   *  помнят: не найдут плеера — Kodik останется (_silenceKeep) */
  _silenceGo(s) {
    const ep = this.episodes[this.currentEp];
    if (!ep) return;
    const st = this._fallbackState(ep.num);
    const free = this.currentDubs.some((d, i) => i !== this.currentDubIdx && !st.failed.has(this._fallbackKey(d)));
    const other = (state.backendSources || []).some(src => src !== this._activeSource && !st.sources.has(src));
    if (st.moves >= LIMIT || (!free && !other)) return;
    st.keep = { s, at: st.at, source: this._activeSource, episodes: this.episodes, ep: this.currentEp,
      dubs: this.currentDubs, dub: this.currentDubs[this.currentDubIdx] };
    if (s.played) {
      this._midwayGo(s.last);
      return;
    }
    this._fallbackSrc = this._frameSrc();
    this._fallbackNext();
  },

  /** Переходы серии со стоянием st кончились ничем (js/player/fallback.js). Их начала тишина, и кадр Kodik всё ещё в
   *  окне (сторож тот же) — он остаётся: источник, серии и озвучки — как до перехода, слой статуса скрыт; true. Иначе
   *  false — обычный конец */
  _silenceKeep(st) {
    const k = st.keep;
    st.keep = null;
    if (!k || k.s !== this._silence || !this._iframeEl) return false;
    if (this._activeSource !== k.source) {
      this._activateSourceForEpisode(k.source, k.episodes, k.ep);
      this._dubsCache.set(this.episodes[this.currentEp].num, k.dubs);
    }
    st.at = k.at;
    this.currentDubs = k.dubs;
    this.currentDubIdx = k.dubs.indexOf(k.dub);
    this.renderDubs();
    this.hideOverlay();
    return true;
  },
};
