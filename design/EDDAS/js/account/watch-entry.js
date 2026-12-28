/*
 * Строка «Продолжить просмотр» сервера (как в GET /account/history) — запись state.watch. Одна функция для входа
 * (account/personal.js), страницы «Продолжить просмотр» (account/continue.js), ответа «не смотрел»
 * (account/store-watch.js) и кадра «personal» со своим прогрессом (account/live-personal.js).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

/** Запись state.watch из строки сервера h: at — её updated_at (по нему порядок плиток, как в ленте сервера),
 *  серия, точка, длительность, всего серий, название и постер */
export function watchEntry(h) {
  return {
    at: Date.parse(h.updated_at || "") || Date.now(),
    title: h.title || "",
    cover: h.poster_url || "",
    ep: h.last_episode || 1,
    time: h.episode_seconds || 0,
    duration: h.episode_duration || 0,
    total: h.episodes_total || 0,
  };
}

/** Вся лента GET /account/history — карта state.watch: mal_id → запись */
export function watchMap(history) {
  return Object.fromEntries((history || []).map(h => [String(h.mal_id), watchEntry(h)]));
}
