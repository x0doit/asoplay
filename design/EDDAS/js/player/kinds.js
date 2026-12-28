/*
 * Виды плеера на странице тайтла (П18). Панель или автомат самопроверки выключили вид (js/shared/site.js players — в
 * av:status) — его озвучки уходят из меню и кэша серий сразу, без запроса, кроме той, что в кадре: она уходит, когда
 * с неё перейдут (playDub → _takeDub). Вид вернулся — один запрос озвучек серии через случайную паузу до REFETCH_MS.
 * Вид озвучки — по адресу её кадра (js/shared/player-kinds.js); адреса нет — озвучка остаётся: выберут — сервер даст
 * кадр ошибки player_off, и fallback пойдёт дальше. Озвучка в кадре:
 * - выключена вручную (off_manual) — прокси режет Kodik и Alloha, а потоки CVH и VK — нет, поэтому страница уходит
 *   сама: посреди серии — с той же секунды (js/player/midway.js), до показа — к следующей озвучке, как после кадра
 *   ошибки (js/player/fallback.js);
 * - выключена автоматом (off, только в режиме act) — играет дальше; первая же просьба кадра о перезапуске
 *   (js/player/frame-reload.js, _kindOff) — переход с той же секунды, а не вторая, как в H2.1.
 * Кадр ошибки player_off посреди серии — тоже с той же секунды (_offAt), и после «Повторить» в midway.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as site from "../shared/site.js";
import { playerKindOf } from "../shared/player-kinds.js";

// Вид вернулся — озвучки серии заново через случайную паузу до стольких мс: вкладки зрителей не идут разом
const REFETCH_MS = 10_000;

const isOff = s => s === "off" || s === "off_manual";

export const kindMethods = {
  /** Подписка на av:site — один раз на плеер; снимает её destroy (_unwatchKinds). Виды на этот миг — точка отсчёта */
  _watchKinds() {
    if (this._onKinds) return;
    this._kindsSeen = site.players();
    this._onKinds = e => { if (e.detail?.changed?.has("players")) this._kindsChanged(); };
    document.addEventListener("av:site", this._onKinds);
  },

  /** Снять подписку и отложенный запрос озвучек (уход со страницы) */
  _unwatchKinds() {
    if (this._onKinds) document.removeEventListener("av:site", this._onKinds);
    this._onKinds = null;
    if (this._kindsTimer) clearTimeout(this._kindsTimer);
    this._kindsTimer = null;
  },

  /** Вид играющей озвучки — по адресу её кадра; адреса нет — null */
  _playingKind() {
    return playerKindOf(this.currentDubs?.[this.currentDubIdx]?.iframeUrl);
  },

  /** Выключен ли вид играющей озвучки — в панели или автоматом: тогда первая же просьба кадра о перезапуске —
   *  переход с той же секунды (js/player/frame-reload.js) */
  _kindOff() {
    const kind = this._playingKind();
    return !!kind && isOff(site.players()[kind]);
  },

  /** Виды сменились (av:site players): выключенные — из меню и кэша серий; вид играющей выключен вручную — уход с
   *  неё; вернулся хоть один — запрос озвучек серии через паузу (один на несколько смен подряд) */
  _kindsChanged() {
    if (this.destroyed) return;
    const now = site.players(), was = this._kindsSeen || {};
    this._kindsSeen = now;
    const kinds = [...new Set([...Object.keys(was), ...Object.keys(now)])];
    const off = new Set(kinds.filter(k => isOff(now[k]) && !isOff(was[k])));
    if (off.size && this._dropKindDubs(off)) this.renderDubs();
    const kind = this._playingKind();
    if (kind && now[kind] === "off_manual" && was[kind] !== "off_manual") this._leaveOffKind();
    if (kinds.some(k => !isOff(now[k]) && isOff(was[k])) && !this._kindsTimer) {
      this._kindsTimer = setTimeout(() => { this._kindsTimer = null; this._kindsBack(); }, Math.random() * REFETCH_MS);
    }
  },

  /** Озвучки видов kinds — из кэша серий и из меню, кроме текущей; номер текущей — по объекту. Меню сменилось — true
   *  (нарисовать его — дело вызвавшего) */
  _dropKindDubs(kinds) {
    const gone = d => kinds.has(playerKindOf(d?.iframeUrl));
    const dubs = this.currentDubs || [];
    const playing = dubs[this.currentDubIdx];
    const kept = dubs.filter(d => d === playing || !gone(d));
    const changed = kept.length !== dubs.length;
    for (const [num, list] of this._dubsCache) {
      if (list !== dubs) this._dubsCache.set(num, list.filter(d => !gone(d)));
      else if (changed) this._dubsCache.set(num, kept);
    }
    if (!changed) return false;
    this.currentDubs = kept;
    this.currentDubIdx = Math.max(0, kept.indexOf(playing));
    return true;
  },

  /** Текущей становится озвучка d (playDub, js/player/dub-menu.js): озвучки выключенных видов, кроме d, — из меню и
   *  кэша серий, так уходит и та, с которой перешли; номер текущей — по объекту d; меню — заново */
  _takeDub(d) {
    const now = site.players();
    const off = new Set(Object.keys(now).filter(k => isOff(now[k])));
    this.currentDubIdx = this.currentDubs.indexOf(d);
    if (off.size) this._dropKindDubs(off);
    this.renderDubs();
  },

  /** Вид играющей озвучки выключили в панели: посреди серии — переход с той же секунды (midway), до показа — к
   *  следующей озвучке, как после кадра ошибки; серии нет — ничего */
  _leaveOffKind() {
    if (!this.episodes?.[this.currentEp]) return;
    if (this._lastTime > 0) { this._midwayGo(this._lastTime); return; }
    this._fallbackSrc = this._frameSrc();
    this._fallbackNext();
  },

  /** Секунда, с которой уходить с выключенного вида: где смотрели (_lastTime), иначе — с которой «Повторить» в midway
   *  начал серию заново, если это та же загрузка серии (_retryAt, _reqId); не смотрели — 0 */
  _offAt() {
    if (this._lastTime > 0) return this._lastTime;
    const retry = this._retryAt;
    return retry && retry.reqId === this._reqId ? retry.at : 0;
  },

  /** Вид вернулся: озвучки текущей серии заново (один запрос), совпавшие — прежними, с адресами кадров, новым — адреса
   *  заранее; озвучки видов, что ещё выключены, — нет; кэш других серий — пуст (возьмут заново при переходе); меню —
   *  заново, выбранная — та же. Ушли со страницы, сменились серия или список (выключили вид, переход к другому
   *  источнику), сбой запроса — ничего */
  async _kindsBack() {
    const ep = this.episodes?.[this.currentEp], reqId = this._reqId, before = this.currentDubs;
    if (this.destroyed || !ep || !before?.length) return;
    const src = before[this.currentDubIdx]?._src;
    if (src && src !== (ep._src || this._activeSource)) return;
    let fresh = [];
    try { fresh = await this._loadEpisodeDubs(ep, reqId, { retryStale: false }); } catch (_) { return; }
    const live = () => !this.destroyed && reqId === this._reqId && this.currentDubs === before;
    if (!live() || !fresh.length) return;
    // Совпавшие — прежними объектами, каждый не больше раза: по ключу источника, затем по подписи. Не по _dubKey: у
    // «Озвучка X» и «Дубляж X» он общий — вернувшаяся подменила бы оставшуюся
    const pool = new Set(before);
    const take = (d, same) => {
      for (const k of pool) if (k._src === d._src && same(k)) { pool.delete(k); return k; }
      return null;
    };
    const byKey = fresh.map(d => (d._sourceKey ? take(d, k => k._sourceKey === d._sourceKey) : null));
    const all = fresh.map((d, i) => byKey[i] || take(d, k => k.label === d.label) || d);
    await this._prefetchDubUrls(all, reqId);
    if (!live()) return;
    const cur = before[this.currentDubIdx], now = site.players();
    const merged = all.filter(d => d === cur || !isOff(now[playerKindOf(d.iframeUrl)]));
    if (cur && !merged.includes(cur)) merged.splice(Math.min(this.currentDubIdx, merged.length), 0, cur);
    for (const num of [...this._dubsCache.keys()]) if (num !== ep.num) this._dubsCache.delete(num);
    this._dubsCache.set(ep.num, merged);
    this.currentDubs = merged;
    this.currentDubIdx = Math.max(0, merged.indexOf(cur));
    this.renderDubs();
  },
};
