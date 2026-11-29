/*
 * Вход и проверка входа: refresh (кто вошёл, по /auth/me) и login (почта и пароль).
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as realtime from "../shared/realtime.js";
import { ctx, _fetchJson } from "./context.js";
import { _resetPersonal, _hydratePersonal } from "./personal.js";
import { maybeOfferLocalImport } from "./local-import.js";
import { renderHeader } from "./header.js";

/** Перепроверяет вход по /auth/me: вошёл — _hydratePersonal и через 600 мс maybeOfferLocalImport,
 *  гость — _resetPersonal; затем renderHeader. Сбой или unavailable у вошедшего — всё как было.
 *  Возвращает ctx.state.user. */
export async function refresh() {
  let r = null;
  try { r = await _fetchJson("/auth/me", { credentials: "include" }); } catch (_) { r = null; }
  // Вход сейчас не проверить (сервер не ответил; база или соцсеть недоступны — unavailable): это не выход — вошедшая
  // вкладка остаётся как была, со своим
  if (ctx.state.user && (!r || r.unavailable)) return ctx.state.user;
  ctx.state.user = r && r.authenticated ? r.user : null;
  if (ctx.state.user) {
    await _hydratePersonal();
    // If this browser still has old guest data in localStorage, offer a
    // one-shot import on the next tick.
    setTimeout(() => { maybeOfferLocalImport(); }, 600);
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
  setTimeout(() => { maybeOfferLocalImport(); }, 300);
  return r.user;
}
