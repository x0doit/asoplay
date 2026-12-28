/*
 * Начало и конец сессии: первые запросы входа и setup из app.js, вход, закрытый извне (выход в другой вкладке,
 * бан, удаление аккаунта), и окно «Аккаунт удалён».
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import {
  ctx, authConfig, _socialLogin, _fetchJson, socialSiteUrl, socialSiteName, esc, setContext, mergeAuthConfig,
} from "./context.js";
import { _openDialog } from "./ui.js";
import { maybeOfferAsAccount, resetAsHint } from "./as-hint.js";
import { _dropTitleFriends } from "./title-friends.js";
import { _signingOut } from "./header.js";
import { refresh } from "./auth.js";
import { lazy } from "../shared/lazy.js";

/** Первые запросы слоя аккаунта, /auth/config и /auth/me: app.js шлёт их вместе с /health, а ответы принимает setup
 *  в прежнем порядке. ctx ещё нет, а адрес сервера на сайте пустой (тот же адрес), поэтому адрес — полный, от адреса
 *  документа, как у fetch. Отказ до setup не всплывает, а там — как прежде: настройки по умолчанию, вход не проверен */
export function firstRequests(backendUrl) {
  const at = (path) => new URL(`${backendUrl}${path}`, document.baseURI).href;
  const held = (p) => { p.catch(() => {}); return p; };
  return {
    config: held(_fetchJson(at("/auth/config"))),
    me: held(_fetchJson(at("/auth/me"), { credentials: "include" })),
  };
}

/** Точка входа, её вызывает app.js. hooks — помощники приложения (nav, render, outlet, imgUrl, esc, адрес
 *  сервера, общий объект state); всё остальное в модуле берёт их через ctx. first — уже начатые первые запросы
 *  (firstRequests); нет — setup начинает их сам */
export async function setup(hooks, first = firstRequests(hooks.backendUrl)) {
  setContext(hooks);
  try {
    const cfg = await first.config;
    if (cfg) {
      mergeAuthConfig(cfg);
      if (cfg.social) authConfig.social = { ...authConfig.social, ...cfg.social };
    }
  } catch (_) { /* non-fatal; defaults stay */ }
  // Expose the social config on shared state so app.js can read it from
  // any view (e.g. the "supported by" banner on the anime page).
  ctx.state.social = authConfig.social;
  // Способы входа выключили или включили в панели Anime Social — страница входа сразу показывает новые
  document.addEventListener("av:site", (e) => {
    if (!e.detail.changed.has("login")) return;
    // Страница входа — модуль ленивый (js/shared/lazy.js); пока шёл, ушли со входа — не рисуем
    const onLogin = () => location.pathname.startsWith("/login");
    if (onLogin()) {
      lazy("./login-page.js", import.meta.url, () => import("./login-page.js"), { still: onLogin })
        .then((m) => m?.viewLogin(new URLSearchParams(location.search)));
    }
    if (!_socialLogin()) document.querySelector(".as-hint")?.remove();
  });
  await refresh({ me: first.me });
  maybeOfferAsAccount();
}
let _ending = false;  // конец уже обрабатывается: за 4001 сразу приходит гостевой hello

/** Вход закрыли извне (reason из av:session-ended, "" — гостевой hello): refresh(); вход жив — ничего,
 *  иначе сброс «Продолжить как» и друзей тайтла, ctx.rerender(), при account_deleted — окно
 *  «Аккаунт удалён». Гость, свой logout или уже идущая обработка — пропуск. */
export async function _sessionEnded(reason) {
  if (!ctx?.state.user || _signingOut || _ending) return;
  _ending = true;
  try {
    await refresh();
    if (ctx.state.user) return;  // вход жив: закрыли не эту сессию
    resetAsHint();  // «Продолжить как» — заново: прежний ответ соцсети о входе устарел
    _dropTitleFriends();
    ctx.rerender?.();
    if (reason === "account_deleted") _openAccountGone();
  } finally {
    _ending = false;
  }
}

/** Окно после account_deleted: восстановить аккаунт можно только в соцсети (POST /me/restore клиенту закрыт) — дальше
 *  человек просто войдёт снова. Срока в событии нет, поэтому без даты */
function _openAccountGone() {
  const site = esc(socialSiteName());
  _openDialog("gone-overlay", `
    <button type="button" class="ed-iconbtn av-dialog__close gate-close" aria-label="Закрыть" title="Закрыть" data-dialog-close><i class="fas fa-xmark" aria-hidden="true"></i></button>
    <h2 class="ed-dialog__title" id="avGoneTitle">Аккаунт удалён</h2>
    <p class="ed-dialog__text">Его можно восстановить в ${site} в течение 12 месяцев — списки и история на AsoPlay вернутся.</p>
    <div class="ed-dialog__actions">
      <a class="ed-btn ed-btn--secondary" href="${esc(socialSiteUrl())}" target="_blank" rel="noopener">Восстановить в ${site}</a>
      <button type="button" class="ed-btn ed-btn--primary" data-dialog-close autofocus>Понятно</button>
    </div>`, { label: "avGoneTitle" });
}
