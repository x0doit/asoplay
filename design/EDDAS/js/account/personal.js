/*
 * Личные данные вошедшего в памяти страницы: загрузка после входа (_hydratePersonal) и сброс до гостя,
 * прогресс, который годится для истории, и озвучки гостя в этом браузере (av_guest_dubs).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, PRIVACY_DEFAULTS, _fetchJson } from "./context.js";
import { watchMap } from "./watch-entry.js";

/** Годится ли прогресс серии для истории просмотра: seconds ≥ 300 или ≥ 92% duration (если известна). */
export function _historyQualifiedProgress(seconds, duration) {
  const sec = Number(seconds || 0);
  const dur = Number(duration || 0);
  return sec >= 300 || (dur > 0 && sec >= dur * 0.92);
}

// Ordered [malId, dubKey] pairs: object keys that look like numbers lose insertion
// order, and the oldest choices must be the ones dropped at the cap.
const GUEST_DUBS_KEY = "av_guest_dubs";
const GUEST_DUBS_LIMIT = 300;

/** Пары [malId, dubKey] озвучек гостя из localStorage av_guest_dubs, старые первыми;
 *  битый JSON или не массив — [], пары не из двух элементов отброшены. */
function _guestDubPairs() {
  try {
    const pairs = JSON.parse(localStorage.getItem(GUEST_DUBS_KEY) || "[]");
    return Array.isArray(pairs) ? pairs.filter(p => Array.isArray(p) && p.length === 2) : [];
  } catch (_) {
    return [];
  }
}

/** Озвучки гостя из av_guest_dubs картой malId → ключ озвучки (для ctx.state.dubPrefs гостя). */
function _loadGuestDubs() {
  return Object.fromEntries(_guestDubPairs());
}

/** Запоминает озвучку key гостя для тайтла malId в localStorage av_guest_dubs: прежняя пара тайтла
 *  убрана, новая — в конец, хранятся последние 300; ошибка записи молча пропускается. */
export function _rememberGuestDub(malId, key) {
  const pairs = _guestDubPairs().filter(([id]) => id !== malId);
  pairs.push([malId, key]);
  try { localStorage.setItem(GUEST_DUBS_KEY, JSON.stringify(pairs.slice(-GUEST_DUBS_LIMIT))); } catch (_) {}
}

// Поколение личного: растёт с каждой загрузкой (_hydratePersonal) и сбросом (_resetPersonal). Ответы загрузки, после
// начала которой был выход, вход или новая загрузка, уже чужие — не пишутся
let _gen = 0;

/** Гость: своего прежнего входа нет ни в чём — списки и избранное (кнопки страницы тайтла читают их без проверки
 *  входа), история, оценки, озвучки, настройки, приватность */
export function _resetPersonal() {
  _gen++;
  ctx.state.lists = {};
  ctx.state.favorites = {};
  ctx.state.watch = {};
  ctx.state.ratings = {};
  ctx.state.dubPrefs = _loadGuestDubs();
  ctx.state.autoNext = true;
  ctx.state.autoAddLists = true;
  ctx.state.favoriteDub = "";
  ctx.state.privacy = { ...PRIVACY_DEFAULTS };
}

/** Параллельно грузит /account/{lists,history,ratings,dub-prefs,settings,privacy} в ctx.state: lists,
 *  favorites (из lists), watch, ratings, dubPrefs, autoNext, autoAddLists, favoriteDub, privacy;
 *  сбой отдельного запроса — его значение по умолчанию. Пока шли, был выход, вход или новая загрузка — не пишет. */
export async function _hydratePersonal() {
  const gen = ++_gen;
  const out = await Promise.all([
    _fetchJson("/account/lists").catch(() => []),
    _fetchJson("/account/history").catch(() => []),
    _fetchJson("/account/ratings").catch(() => ({})),
    _fetchJson("/account/dub-prefs").catch(() => ({})),
    _fetchJson("/account/settings").catch(() => ({ autonext: true, auto_add_lists: true })),
    _fetchJson("/account/privacy").catch(() => ({ ...PRIVACY_DEFAULTS })),
  ]);
  if (gen !== _gen) return;
  const [lists, history, ratings, dubPrefs, settings, privacy] = out;

  // state.lists — единая карта (mal_id → {status, is_favorite, ...}).
  ctx.state.lists = Object.fromEntries(
    (lists || []).map(l => [String(l.mal_id), {
      status: l.status,
      status_source: l.status_source,
      is_favorite: !!l.is_favorite,
      title: l.title || "",
      cover: l.poster_url || "",
      at: Date.parse(l.updated_at || l.added_at || "") || Date.now(),
    }])
  );
  // state.favorites — деривация от списков (для старого UI-кода).
  ctx.state.favorites = {};
  for (const [id, v] of Object.entries(ctx.state.lists)) {
    if (v.is_favorite) {
      ctx.state.favorites[id] = { at: v.at, title: v.title, cover: v.cover };
    }
  }
  // state.watch — прогресс (для экрана «Продолжить просмотр»).
  ctx.state.watch = watchMap(history);
  ctx.state.ratings = ratings || {};
  ctx.state.dubPrefs = dubPrefs || {};
  ctx.state.autoNext = (settings && settings.autonext) !== false;
  ctx.state.autoAddLists = settings ? !!settings.auto_add_lists : true;
  ctx.state.favoriteDub = (settings && settings.favorite_dub) || "";
  ctx.state.privacy = { ...PRIVACY_DEFAULTS, ...(privacy || {}) };
}
