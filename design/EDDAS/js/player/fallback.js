/*
 * Переход к другому плееру, когда кадр не играет: кадр ошибки сервера или наш кадр шлёт asoplay:frame-error
 * (core/modules/player/frame.py; наш кадр — событием failed, js/player/remote.js) — следующая озвучка серии без
 * неудачных, затем
 * другой источник; переходов на серию — не больше LIMIT; «Видео пока не найдено» — только когда пробовать больше
 * нечего. Сохранённый выбор зрителя не меняется. Видео уже играло (played) — перехода нет: там восстановление кадра
 * (js/player/frame-reload.js) и его плашка. Посреди серии переходы начинает js/player/midway.js (режим st.at): с той
 * же секунды, кандидаты с перемоткой первыми, в конце — «Не получилось продолжить». Кадр ошибки player_off (вид
 * плеера выключен, js/player/kinds.js) посреди серии — тоже с той же секунды.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { armMidwayResume, seekKindOf } from "./midway.js";

// Переходов к другому плееру на серию — не больше: дальше «Видео пока не найдено», а не перебор по кругу
export const LIMIT = 8;
// Плашка «Переключили на «…»» — столько; у плашки снимка кадра — свои 1,8 с (_flashPlayerNotice)
const NOTICE_MS = 3000;
// Плашка — через столько после load нового кадра: в WebKit (Safari) load приходит раньше сообщения кадра ошибки
// (замер 2026-11-29: 24 из 24, сообщение позже на 1–43 мс); в Chrome в том же замере сообщение раньше load
const SETTLE_MS = 300;

export const fallbackMethods = {
  /** Сообщение кадра об ошибке (asoplay:frame-error). Видео ещё не играло — переход (_fallbackNext), один на адрес
   *  кадра: элемент кадра один на все озвучки (createIframe меняет ему адрес), и повтор с того же адреса не в счёт,
   *  пока зритель не нажал «Повторить» (createIframe с reload — новая попытка, отметка снята). Играло (played) —
   *  ничего: восстановление кадра и его плашка. true — сообщение разобрано, иначе false */
  _handleFrameErrorMessage(data) {
    if (data?.type !== "asoplay:frame-error") return false;
    // Здесь решится, что делать с видео, которое уже играло: пока — восстановление кадра (выпуск A)
    if (data.played) return true;
    const src = this._frameSrc();
    if (src && src === this._fallbackSrc) return true;
    // Вид плеера выключен (П18), а серию уже смотрели — переход с той же секунды, не с начала: и после просьбы кадра
    // о перезапуске, и после «Повторить» (js/player/kinds.js, _offAt)
    const at = data.reason === "player_off" ? this._offAt() : 0;
    if (at > 0) { this._midwayGo(at); return true; }
    this._fallbackSrc = src;
    this._fallbackNext();
    return true;
  },

  /** Адрес кадра плеера без #-части (в ней громкость); кадра нет — пусто */
  _frameSrc() {
    return String(this._iframeEl?.src || "").split("#")[0];
  },

  /** Неудачи серии num: озвучки «источник|подпись», источники, где пробовать нечего, и число переходов; другая серия —
   *  с чистого листа */
  _fallbackState(num) {
    if (this._fallback?.num !== num) this._fallback = { num, failed: new Set(), sources: new Set(), moves: 0 };
    return this._fallback;
  },

  /** Ключ озвучки dub для неудач: её источник (иначе активный) и подпись */
  _fallbackKey(dub) {
    return `${dub?._src || this._activeSource || ""}|${dub?.label || ""}`;
  },

  /** Номер озвучки для перехода в текущем списке: первая без неудачи — сначала озвучки, затем субтитры, в порядке
   *  списка; посреди серии (st.at) — озвучка с перемоткой, субтитры с перемоткой, озвучка без, субтитры без
   *  (seekKindOf); нет такой — -1 */
  _fallbackDubIndex() {
    const failed = this._fallback?.failed || new Set();
    const free = this.currentDubs.map((dub, i) => i).filter(i => !failed.has(this._fallbackKey(this.currentDubs[i])));
    const voice = i => !this._isSubDub(this.currentDubs[i]);
    if (this._fallback?.at == null) return free.find(voice) ?? free[0] ?? -1;
    const seeks = i => !!seekKindOf(this.currentDubs[i].iframeUrl);
    return [i => seeks(i) && voice(i), seeks, voice, () => true].map(f => free.find(f)).find(i => i != null) ?? -1;
  },

  /** Текущая озвучка не сыграла (кадр ошибки или видео нет): она — в неудачи, дальше следующая озвучка серии, нет её —
   *  другой источник без тех, где пробовать нечего; у него — озвучка по выбору зрителя (_pickDubIndex). Документ
   *  нового кадра загрузился (load), и за SETTLE_MS после load кадр не сказал, что не играет, — плашка «Переключили
   *  на «…»» с коротким именем, как на кнопке озвучки (_shortDubLabel), на NOTICE_MS. Переходов уже LIMIT или
   *  пробовать нечего — «Видео пока не найдено»; переходы начала тишина Kodik, и его кадр ещё в окне — он остаётся
   *  (_silenceKeep, js/player/silence.js). Посреди серии (st.at) новому кадру — перемотка к той же секунде
   *  (armMidwayResume), плашка — _midwayPlate, а конец — _midwayGiveUp. Устаревший запрос (другая серия) или ушли
   *  со страницы — ничего */
  async _fallbackNext() {
    const reqId = this._reqId;
    const ep = this.episodes[this.currentEp];
    if (!ep || this.destroyed) return;
    const st = this._fallbackState(ep.num);
    const end = () => this._silenceKeep(st) || (st.at != null ? this._midwayGiveUp() : this.renderUnavailable());
    const dub = this.currentDubs[this.currentDubIdx];
    if (dub) st.failed.add(this._fallbackKey(dub));
    if (st.moves >= LIMIT) { end(); return; }
    st.moves += 1;
    let idx = this._fallbackDubIndex();
    if (idx < 0) {
      st.sources.add(dub?._src || this._activeSource);
      this.status("Ищем у другого источника…");
      let found = null;
      try {
        found = await this._tryAlternativeSourceForEpisode(ep.num, reqId, st.sources);
      } catch (err) {
        console.warn("fallback: other sources failed", err);
      }
      if (reqId !== this._reqId || this.destroyed) return;
      if (!found?.dubs?.length) { end(); return; }
      this.currentDubs = found.dubs;
      idx = this._pickDubIndex(found.dubs);
      // Посреди серии выбор зрителя без перемотки уступает первой озвучке с перемоткой, если она есть
      const seekable = st.at != null && !seekKindOf(found.dubs[idx]?.iframeUrl) ? this._fallbackDubIndex() : -1;
      if (seekable >= 0 && seekKindOf(found.dubs[seekable].iframeUrl)) idx = seekable;
    }
    this.currentDubIdx = idx;
    this.renderDubs();
    const target = this.currentDubs[idx];
    const failedSrc = this._fallbackSrc;
    const shown = await this.playDub(idx);
    // Кадра нет: у озвучки нет видео, и playDub сам ушёл в следующий переход — дальше ведёт он, не этот
    if (!shown || reqId !== this._reqId || this.destroyed || this.currentDubs[this.currentDubIdx] !== target) return;
    // Адрес кадра тот же, что не сыграл: кадр не перезагрузится и второй раз не скажет — дальше сразу
    if (failedSrc && this._frameSrc() === failedSrc) { await this._fallbackNext(); return; }
    // До load в окне ещё прежний кадр. Кадр ошибки за паузу скажет, что не играет (_fallbackSrc), или переход уже
    // сменил адрес — тогда это не «переключили»; once: новый load внутри того же кадра — не переход
    const frame = this._iframeEl, src = this._frameSrc();
    if (st.at != null) armMidwayResume(this, st.at);
    frame?.addEventListener?.("load", () => setTimeout(() => {
      if (reqId !== this._reqId || this.destroyed || this._frameSrc() !== src || this._fallbackSrc === src) return;
      if (st.at != null) this._midwayPlate(target, st.at);
      else this._flashPlayerNotice(`Переключили на «${this._shortDubLabel(target)}»`, false, NOTICE_MS);
    }, SETTLE_MS), { once: true });
  },
};
