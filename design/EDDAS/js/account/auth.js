/*
 * Вход и проверка входа: refresh (кто вошёл, по /auth/me) и login (почта и пароль).
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as realtime from "../shared/realtime.js";
import { ctx, _fetchJson } from "./context.js";
import { _resetPersonal, _hydratePersonal } from "./personal.js";
import { lazy } from "../shared/lazy.js";
import { renderHeader } from "./header.js";

// Предложение перенести списки гостя: модуль ленивый (js/shared/lazy.js), в фоне — не загрузился, молча. Не через
// account/lazy-views.js: та берёт страницу входа, а страница входа — login отсюда (вышел бы цикл импорта)
const offerLocalImport = () =>
  lazy("./local-import.js", import.meta.url, () => import("./local-import.js"), { background: true })
    .then((m) => m?.maybeOfferLocalImport());

/** Перепроверяет вход по /auth/me: вошёл — _hydratePersonal и через 600 мс offerLocalImport,
 *  гость — _resetPersonal; затем renderHeader. Сбой или unavailable у вошедшего — всё как было. me — уже
 *  начатый запрос /auth/me (первый вход страницы, account/session.js firstRequests), иначе новый.
 *  Возвращает ctx.state.user. */
export async function refresh({ me } = {}) {
  let r = null;
  try { r = await (me || _fetchJson("/auth/me", { credentials: "include" })); } catch (_) { r = null; }
  // Вход сейчас не проверить (сервер не ответил; база или соцсеть недоступны — unavailable): это не выход — вошедшая
  // вкладка остаётся как была, со своим
  if (ctx.state.user && (!r || r.unavailable)) return ctx.state.user;
  ctx.state.user = r && r.authenticated ? r.user : null;
  if (ctx.state.user) {
    await _hydratePersonal();
    // If this browser still has old guest data in localStorage, offer a
    // one-shot import on the next tick.
    setTimeout(offerLocalImport, 600);
  } else {
    _resetPersonal();
  }
  renderHeader();
  return ctx.state.user;
}

/** Вход по логину (почте) и паролю: POST /auth/login, затем личные данные, шапка, живое соединение уже от имени
 *  человека и предложение перенести записи браузера в аккаунт. Ответ — пользователь */
export async function login(identity, password) {
  const r = await _fetchJson("/auth/login", {
    method: "POST",
    body: { login: identity, password },
  });
  ctx.state.user = r.user;
  await _hydratePersonal();
  renderHeader();
  // Соединение открывалось гостем — теперь от имени человека: присутствие и события друзей
  realtime.restart();
  setTimeout(offerLocalImport, 300);
  return r.user;
}
