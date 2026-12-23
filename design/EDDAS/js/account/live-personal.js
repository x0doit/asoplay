/*
 * Свои оценки и озвучки, выбранные на тайтлах, — сразу во всех вкладках вошедшего. Источник — кадр «personal» по /ws
 * (сервер шлёт его после записи во все вкладки человека, и в ту, что сменила: core/functions/personal_live.py) и
 * перечитывание после обрыва связи: кадры за обрыв не дошли. Значения — в ctx.state так же, как при входе
 * (personal.js); места на экране слушают событие av:personal-updated {what, mal_id}: звёзды «Ваша оценка» на странице
 * тайтла (app/anime-shell.js). Выбранная озвучка открытый плеер не переключает: выбор вкладки сильнее
 * (player/dubs.js), новую плеер возьмёт при следующем открытии тайтла.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson } from "./context.js";

/** Событие для мест на экране: what — часть кадра или "all" после перечитывания, mal_id — её тайтл. */
function updated(what, malId) {
  document.dispatchEvent(new CustomEvent("av:personal-updated", { detail: { what, mal_id: malId } }));
}

/** Одна часть кадра — в ctx.state: rating {mal_id, score; 0 — оценку сняли} или dub {mal_id, dub_norm}; затем
 *  av:personal-updated. Гостю, части без тайтла и незнакомой части — ничего; activity здесь не читается. */
export function applyPersonal({ what, mal_id: malId, score, dub_norm: dub } = {}) {
  const key = String(malId || "");
  if (!ctx?.state.user || !Number(key)) return;
  if (what === "rating") {
    if (Number(score) > 0) ctx.state.ratings[key] = Number(score);
    else delete ctx.state.ratings[key];
  } else if (what === "dub" && dub) {
    ctx.state.dubPrefs[key] = dub;
  } else return;
  updated(what, Number(key));
}

/** После обрыва связи: GET /account/ratings и /account/dub-prefs целиком, как при входе; не пришедшая часть не
 *  меняется. Затем av:personal-updated {what: "all"}. */
export async function rereadPersonal() {
  if (!ctx?.state.user) return;
  const [ratings, dubPrefs] = await Promise.all([
    _fetchJson("/account/ratings").catch(() => null),
    _fetchJson("/account/dub-prefs").catch(() => null),
  ]);
  if (!ctx.state.user) return;  // вышел, пока шли ответы
  if (ratings) ctx.state.ratings = ratings;
  if (dubPrefs) ctx.state.dubPrefs = dubPrefs;
  updated("all", 0);
}
