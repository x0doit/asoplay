/*
 * Пуск следующей серии после автоперехода (жалоба №5). Новый кадр сам не играет, а «играй» страница шлёт только из
 * _resumePlay: «Продолжить», пересоздание кадра, переход посреди серии. Автопереход (js/player/autonext.js) взводит
 * один пуск на свою загрузку серии: тот же запрос серии (_reqId), тот же кадр и тот же адрес. Зритель сменил серию,
 * озвучку или плеер, пока она грузилась, — пуска нет; щелчок по серии и кнопки серий пуск не взводят (слово
 * владельца 24.12). Наш кадр — asoplay:play после его frame-ready, без перемотки: серия с начала. Kodik — его API
 * play после загрузки документа. Часы тишины (js/player/silence.js) этот пуск не взводит: браузер может не дать
 * пустить видео без нажатия, тогда на кадре его ▶, и переходить к другому плееру не нужно.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { KODIK_SETTLE_MS } from "./midway.js";

/** Автопереход: loading — загрузка следующей серии (playEpisode, _reqId уже новый). Когда она поставила кадр, пуск
 *  ждёт его готовности: наш кадр — frame-ready (nextPlayReady из js/player/frame-messages.js), Kodik — загрузку
 *  документа и KODIK_SETTLE_MS. Загрузка устарела (другой запрос серии), кадра нет или ушли со страницы — ничего */
export function armNextPlay(player, loading) {
  const want = { reqId: player._reqId, frame: null, src: "" };
  player._nextPlay = want;
  Promise.resolve(loading).then(() => {
    if (player.destroyed || player._nextPlay !== want || player._reqId !== want.reqId || !player._iframeEl) return;
    want.frame = player._iframeEl;
    want.src = player._frameSrc();
    if (player._seekKind !== "kodik") return;
    want.frame.addEventListener?.("load", () => setTimeout(() => nextPlayReady(player, "kodik"), KODIK_SETTLE_MS),
      { once: true });
  }, () => {});
}

/** Кадр готов: kind "frame" — frame-ready нашего кадра, "kodik" — загрузка Kodik. Взведённый пуск того же запроса
 *  серии, кадра и адреса — один раз: нашему кадру asoplay:play, Kodik — его API play. Иначе ничего */
export function nextPlayReady(player, kind = "frame") {
  const want = player._nextPlay;
  if (!want?.frame || player.destroyed || player._reqId !== want.reqId || player._iframeEl !== want.frame
      || player._frameSrc() !== want.src || player._seekKind !== kind) return;
  player._nextPlay = null;
  const target = player._frameWindow();  // окно кадра или заместитель кадра библиотеки (js/player/remote.js)
  if (kind === "frame") target?.postMessage({ type: "asoplay:play" }, "*");
  else target?.postMessage({ key: "kodik_player_api", value: { method: "play" } }, "*");
}
