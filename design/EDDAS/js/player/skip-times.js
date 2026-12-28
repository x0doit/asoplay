/*
 * Края своего поиска по звуку и поправок зрителей для кнопок поверх видео (шаг 3 поиска опенинга): один запрос
 * /src/skip на кадр (core/api/sections/sources/skip.py) — нашему кадру и Kodik, когда длина серии известна, у озвучки
 * есть ключ, а вид плеера — CVH или Kodik. Ответ годится, пока кадр тот же, а длина у плеера совпадает с его длиной
 * (±1 с). Кадр «skips» живого соединения (вкладка подписана на текущую серию, js/player/controls.js) — у серии новые
 * края: запрос заново через случайные 0–SPREAD_MS, чтобы открытые вкладки не пришли разом. Кнопок «Обновить» нет.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { BACKEND } from "../app/base.js";
import { fetchJson } from "../app/api.js";

const KINDS = ["cvh", "kodik"];  // виды плеера, у которых есть свой поиск
const SPREAD_MS = 3000;
let watched = null;  // {player, done}: чей кадр ждёт кадров skips; слушатель на document — один на вкладку

/** Ключ озвучки, номер серии и вид плеера текущего кадра; чего-то нет — null */
function target(player) {
  const dub = player.currentDubs?.[player.currentDubIdx];
  const episode = Number(player.episodes?.[player.currentEp]?.num), kind = player._playingKind();
  return dub?._sourceKey && episode > 0 && KINDS.includes(kind) ? { key: dub._sourceKey, episode, kind } : null;
}

/** Спросить края — один раз на кадр: кадр наш или Kodik, длина больше 60 с, есть ключ озвучки и вид плеера. Ответ —
 *  на player._skipAnswer {…ответ, doc, key, episode, kind}, затем done(); сбой — в этом кадре больше не спрашиваем */
export function askSkipTimes(player, done) {
  const doc = player._frameSrc(), d = Number(player._duration) || 0, kind = player._seekKind;
  if (!doc || player._skipAsked === doc || !(kind === "frame" || kind === "kodik") || !(d > 60)) return;
  const at = target(player);
  if (!at) return;
  player._skipAsked = doc;
  if (!watched) document.addEventListener("av:skips", onSkips);
  watched = { player, done };
  const query = new URLSearchParams({ key: at.key, episode: String(at.episode), d: String(d) });
  fetchJson(`${BACKEND}/src/skip?${query}`, { timeout: 10000, credentials: "include" }).then(answer => {
    if (player.destroyed || player._frameSrc() !== doc) return;
    player._skipAnswer = { ...answer, doc, ...at };
    done();
  }).catch(() => {});
}

/** Ответ /src/skip для текущего кадра при длине серии d: кадр тот же, а длина ответа, если она есть, — ±1 с; иначе
 *  null */
export function skipAnswer(player, d) {
  const answer = player._skipAnswer;
  if (!answer || answer.doc !== player._frameSrc()) return null;
  return answer.duration == null || Math.abs(answer.duration - d) <= 1 ? answer : null;
}

/** Кадр skips: у серии новые края. Эта серия этого тайтла и тот же вид плеера — спросить заново через 0–SPREAD_MS */
function onSkips(event) {
  const frame = event.detail || {}, { player, done } = watched || {};
  const answer = player && !player.destroyed ? player._skipAnswer : null;
  if (!answer || answer.doc !== player._frameSrc() || Number(frame.mal_id) !== Number(player.malId)
      || Number(frame.episode) !== answer.episode || frame.kind !== answer.kind) return;
  setTimeout(() => {
    if (player.destroyed || player._skipAnswer !== answer || player._frameSrc() !== answer.doc) return;
    player._skipAsked = "";
    askSkipTimes(player, done);
  }, Math.random() * SPREAD_MS);
}
