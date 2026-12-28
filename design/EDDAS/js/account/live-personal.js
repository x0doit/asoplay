/*
 * Свои оценки, озвучки, выбранные на тайтлах, и прогресс с «Продолжить просмотр» — сразу во всех вкладках вошедшего.
 * Источник — кадр «personal» по /ws (сервер шлёт его после записи во все вкладки человека, и в ту, что сменила:
 * core/functions/personal_live.py) и перечитывание после обрыва связи: кадры за обрыв не дошли. Значения — в ctx.state
 * так же, как при входе (personal.js); места на экране слушают событие av:personal-updated {what, mal_id}: звёзды «Ваша
 * оценка» и прогресс серий на странице тайтла (app/anime-shell.js), плитки «Продолжить просмотр» (account/continue.js).
 * Выбранная озвучка открытый плеер не переключает: выбор вкладки сильнее (player/dubs.js), новую плеер возьмёт при
 * следующем открытии тайтла. Тайтл, что играет в этой вкладке (watchingNow — та же функция, что даёт «смотрит»
 * друзьям: presenceWatching, js/app.js), свой прогресс ни из кадра, ни из перечитывания не берёт: её state.watch свежее.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson } from "./context.js";
import { watchingNow } from "../shared/realtime.js";
import { watchEntry, watchMap } from "./watch-entry.js";

/** Событие для мест на экране: what — часть кадра или "all" после перечитывания, mal_id — её тайтл. */
function updated(what, malId) {
  document.dispatchEvent(new CustomEvent("av:personal-updated", { detail: { what, mal_id: malId } }));
}

/** Тайтл malId играет в этой вкладке — правило presenceWatching (js/app.js), через realtime */
function playingHere(malId) {
  return Number(watchingNow()?.mal_id || 0) === Number(malId);
}

/** Новая карта state.watch next, но тайтл, что играет в этой вкладке, остаётся как был: запись прежняя или её нет */
function keepPlaying(next) {
  const id = String(watchingNow()?.mal_id || "");
  if (id && ctx.state.watch[id]) next[id] = ctx.state.watch[id];
  else if (id) delete next[id];
  return next;
}

/** Одна часть кадра — в ctx.state: rating {mal_id, score; 0 — оценку сняли}, dub {mal_id, dub_norm}, watch {mal_id,
 *  history — строка «Продолжить просмотр» или null: тайтла там больше нет} или watch_cleared — лента пуста; затем
 *  av:personal-updated. Гостю, части без тайтла, незнакомой части и watch тайтла, что играет здесь, — ничего;
 *  activity здесь не читается. */
export function applyPersonal({ what, mal_id: malId, score, dub_norm: dub, history } = {}) {
  if (!ctx?.state.user) return;
  if (what === "watch_cleared") {
    ctx.state.watch = keepPlaying({});
    updated(what, 0);
    return;
  }
  const key = String(malId || "");
  if (!Number(key)) return;
  if (what === "rating") {
    if (Number(score) > 0) ctx.state.ratings[key] = Number(score);
    else delete ctx.state.ratings[key];
  } else if (what === "dub" && dub) {
    ctx.state.dubPrefs[key] = dub;
  } else if (what === "watch" && !playingHere(key)) {
    if (history) ctx.state.watch[key] = watchEntry(history);
    else delete ctx.state.watch[key];
  } else return;
  updated(what, Number(key));
}

/** После обрыва связи: GET /account/ratings, /account/dub-prefs и /account/history целиком, как при входе; не
 *  пришедшая часть не меняется, тайтл, что играет здесь, — тоже. Затем av:personal-updated {what: "all"}. */
export async function rereadPersonal() {
  if (!ctx?.state.user) return;
  const [ratings, dubPrefs, history] = await Promise.all([
    _fetchJson("/account/ratings").catch(() => null),
    _fetchJson("/account/dub-prefs").catch(() => null),
    _fetchJson("/account/history").catch(() => null),
  ]);
  if (!ctx.state.user) return;  // вышел, пока шли ответы
  if (ratings) ctx.state.ratings = ratings;
  if (dubPrefs) ctx.state.dubPrefs = dubPrefs;
  if (history) ctx.state.watch = keepPlaying(watchMap(history));
  updated("all", 0);
}
