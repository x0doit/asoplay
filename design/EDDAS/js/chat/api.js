/*
 * Чат серии, запросы к /comments своего сервера (он ходит в соцсеть, core/api/sections/comments.py): JSON и
 * cookie сессии; отказ — ChatApiError с кодом и Retry-After, обрыв сети — status 0.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Берут хранилище чата (js/chat/data.js, js/chat/store-live.js) и действия (js/chat/actions.js).
 */

/** Отказ сервера: status, код из detail (as_link_required, rate_limited, own_content…), Retry-After. */
export class ChatApiError extends Error {
  /** Ошибка запроса к /comments. */
  constructor(status, code, retryAfter = 0) {
    super(`${status} ${code}`);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** Запрос к своему серверу: JSON, cookie сессии; отказ — ChatApiError, обрыв сети — status 0. */
export async function request(backend, path, { method = "GET", body } = {}) {
  const init = { method, credentials: "include", headers: {} };
  if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let r;
  try { r = await fetch(backend + path, init); } catch (_) { throw new ChatApiError(0, "network"); }
  if (!r.ok) {
    let code = "";
    try { const j = await r.json(); code = typeof j?.detail === "string" ? j.detail : ""; } catch (_) {}
    throw new ChatApiError(r.status, code, Number(r.headers.get("retry-after")) || 0);
  }
  return (r.headers.get("content-type") || "").includes("json") ? r.json() : null;
}
