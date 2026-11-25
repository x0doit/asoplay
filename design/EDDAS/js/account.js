/*
 * Слой аккаунта: вход, выход и переход к регистрации, личные разделы (избранное, история), окна «войдите» для гостя
 * и store — через него любая запись личных данных идёт либо запросом к серверу (вошедший), либо окном с просьбой
 * войти (гость). Новый прогресс гостя в localStorage не сохраняется; в этом браузере хранится только выбранная
 * гостем озвучка каждого тайтла.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { calendarMonth, dayDate, groupActivity } from "./account/profile-activity.js";
import { activeSection } from "./shared/navigation.js";
import { applyTheme, getTheme, syncThemeLabels, themeLabel } from "./shared/color-theme.js";
import { SheetDrag } from "./shared/sheet-drag.js";
import * as realtime from "./shared/realtime.js";
import * as socialBell from "./account/social-bell.js";
import * as siteState from "./shared/site.js";

let ctx = null;
let authConfig = {
  register_url: "https://animesocial.online/register",
  social: {
    site_name: "AnimeSocial",
    site_url: "https://animesocial.online",
    register_url: "https://animesocial.online/register",
    login_url: "https://animesocial.online/login",
    fallbacks: { avatar: "https://animesocial.online/img/noava.png" },
  },
};

/** Точка входа, её вызывает app.js. hooks — помощники приложения (nav, render, outlet, imgUrl, esc, адрес
 *  сервера, общий объект state); всё остальное в модуле берёт их через ctx */
export async function setup(hooks) {
  ctx = hooks;
  try {
    const cfg = await _fetchJson("/auth/config");
    if (cfg) {
      authConfig = { ...authConfig, ...cfg };
      if (cfg.social) authConfig.social = { ...authConfig.social, ...cfg.social };
    }
  } catch (_) { /* non-fatal; defaults stay */ }
  // Expose the social config on shared state so app.js can read it from
  // any view (e.g. the "supported by" banner on the anime page).
  ctx.state.social = authConfig.social;
  // Способы входа выключили или включили в панели Anime Social — страница входа сразу показывает новые
  document.addEventListener("av:site", (e) => {
    if (!e.detail.changed.has("login")) return;
    if (location.pathname.startsWith("/login")) viewLogin(new URLSearchParams(location.search));
    if (!_socialLogin()) document.querySelector(".as-hint")?.remove();
  });
  await refresh();
  maybeOfferAsAccount();
}

/** Вход через Anime Social: AsoPlay подключён к соцсети и вход не выключен в её панели */
function _socialLogin() {
  return !!authConfig.as_login && siteState.login().social;
}

/** Настройки соцсети (authConfig.social): site_name, site_url, register_url, login_url, fallbacks;
 *  поверх значений по умолчанию — поля social из /auth/config (setup). */
export function getSocialConfig() { return authConfig.social; }

// Вход закрыли: выход в другой вкладке, блокировка или человек сам удалил аккаунт (4001), а вкладка, пропустившая 4001
// (телефон в фоне, связь рвалась), узнаёт это по гостевому hello. Шапка и текущая страница — как у гостя: своё прежнего
// входа убрано сразу, страница перестроена (app.js rerender: играющее видео — после его остановки); удалил аккаунт —
// ещё и окно «Аккаунт удалён». Свой выход (logout) сюда не идёт: его 4001 приходит, пока ждём ответ /auth/logout
let _signingOut = false;
let _ending = false;  // конец уже обрабатывается: за 4001 сразу приходит гостевой hello

/** Вход закрыли извне (reason из av:session-ended, "" — гостевой hello): refresh(); вход жив — ничего,
 *  иначе сброс «Продолжить как» и друзей тайтла, ctx.rerender(), при account_deleted — окно
 *  «Аккаунт удалён». Гость, свой logout или уже идущая обработка — пропуск. */
async function _sessionEnded(reason) {
  if (!ctx?.state.user || _signingOut || _ending) return;
  _ending = true;
  try {
    await refresh();
    if (ctx.state.user) return;  // вход жив: закрыли не эту сессию
    _asHintPromise = null;  // «Продолжить как» — заново: прежний ответ соцсети о входе устарел
    _dropTitleFriends();
    ctx.rerender?.();
    if (reason === "account_deleted") _openAccountGone();
  } finally {
    _ending = false;
  }
}

document.addEventListener("av:session-ended", (e) => _sessionEnded(e.detail?.reason || ""));
document.addEventListener("av:hello", (e) => { if (e.detail?.user_id === null) _sessionEnded(""); });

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

// Имя, адрес страницы или аватар сменились в соцсети (кадр me): шапка и «Настройки → Аккаунт» — сразу
document.addEventListener("av:me", (e) => {
  const user = e.detail?.user;
  if (!ctx?.state.user || !user || user.id !== ctx.state.user.id) return;
  ctx.state.user = user;
  renderHeader();
  const kv = document.querySelector("#avSetAccountKv");
  if (kv) kv.innerHTML = _accountKv(user);
});

/** Запись списка с сервера (как в /account/lists) — в store вкладки; пустые название и постер берутся из прежней */
function _storeListEntry(entry, prev) {
  return {
    status: entry.status,
    status_source: entry.status_source,
    is_favorite: !!entry.is_favorite,
    title: entry.title || prev?.title || "",
    cover: entry.poster_url || prev?.cover || "",
    at: Date.parse(entry.updated_at || "") || Date.now(),
  };
}

// Открытая страница со списками человека — «Списки» или свой профиль — обновляется на месте, когда запись списка
// меняется не её кнопками (кадр «lists»): счётчики и карточки, без экрана загрузки. Изменения за 50 мс — одной пачкой.
let _liveLists = null;      // { root, apply(changes) } — вид, который сейчас на экране
let _liveQueue = [];
let _liveTimer = 0;
window.addEventListener("av:list-updated", (e) => {
  if (!_liveLists) return;
  _liveQueue.push(e.detail || {});
  clearTimeout(_liveTimer);
  _liveTimer = setTimeout(() => {
    const view = _liveLists, changes = _liveQueue;
    _liveQueue = [];
    if (!view?.root.isConnected) { if (view === _liveLists) _liveLists = null; return; }
    view.apply(changes);
  }, 50);
});

/** Свежие счётчики /account/lists/counts (тайтлов в каждом статусе и в избранном); сбой — null. */
async function _freshListCounts() {
  try { return await _fetchJson("/account/lists/counts"); } catch (_) { return null; }
}

/** Счётчики на вкладках со статусами (data-status): нуль — без значка */
function _paintTabCounts(tabsEl, counts) {
  tabsEl?.querySelectorAll("[data-status]").forEach(tab => {
    const n = counts[tab.dataset.status] || 0;
    let badge = tab.querySelector(".ed-tabs__count");
    if (!n) { badge?.remove(); return; }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "ed-tabs__count";
      tab.appendChild(badge);
    }
    badge.textContent = String(n);
  });
}

// Сервер перенёс тайтлы (кадр «lists» по /ws: правило 30 дней, досмотр по каталогу): store обновляется, а страница
// тайтла перекрашивает список так же, как после события плеера
document.addEventListener("av:lists", (e) => {
  if (!ctx?.state.user) return;
  ctx.state.lists = ctx.state.lists || {};
  for (const entry of e.detail?.items || []) {
    if (!entry?.mal_id) continue;
    const key = String(entry.mal_id);
    ctx.state.lists[key] = _storeListEntry(entry, ctx.state.lists[key]);
    window.dispatchEvent(new CustomEvent("av:list-updated", {
      detail: { mal_id: Number(entry.mal_id), applied: [entry.status], entry: ctx.state.lists[key] },
    }));
  }
});

/** Годится ли прогресс серии для истории просмотра: seconds ≥ 300 или ≥ 92% duration (если известна). */
function _historyQualifiedProgress(seconds, duration) {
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
function _rememberGuestDub(malId, key) {
  const pairs = _guestDubPairs().filter(([id]) => id !== malId);
  pairs.push([malId, key]);
  try { localStorage.setItem(GUEST_DUBS_KEY, JSON.stringify(pairs.slice(-GUEST_DUBS_LIMIT))); } catch (_) {}
}

// hide_presence и show_watching — присутствие на AsoPlay (server/presence.py)
const PRIVACY_DEFAULTS = { hide_lists: false, hide_activity: false, hide_presence: false, show_watching: false };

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

/** Гость: своего прежнего входа нет ни в чём — списки и избранное (кнопки страницы тайтла читают их без проверки
 *  входа), история, оценки, озвучки, настройки, приватность */
function _resetPersonal() {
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
 *  сбой отдельного запроса — его значение по умолчанию. */
async function _hydratePersonal() {
  const out = await Promise.all([
    _fetchJson("/account/lists").catch(() => []),
    _fetchJson("/account/history").catch(() => []),
    _fetchJson("/account/ratings").catch(() => ({})),
    _fetchJson("/account/dub-prefs").catch(() => ({})),
    _fetchJson("/account/settings").catch(() => ({ autonext: true, auto_add_lists: true })),
    _fetchJson("/account/privacy").catch(() => ({ ...PRIVACY_DEFAULTS })),
  ]);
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
  ctx.state.watch = Object.fromEntries(
    (history || []).map(h => [String(h.mal_id), {
      at: Date.parse(h.updated_at || "") || Date.now(),
      title: h.title || "",
      cover: h.poster_url || "",
      ep: h.last_episode || 1,
      time: h.episode_seconds || 0,
      duration: h.episode_duration || 0,
      total: h.episodes_total || 0,
    }])
  );
  ctx.state.ratings = ratings || {};
  ctx.state.dubPrefs = dubPrefs || {};
  ctx.state.autoNext = (settings && settings.autonext) !== false;
  ctx.state.autoAddLists = settings ? !!settings.auto_add_lists : true;
  ctx.state.favoriteDub = (settings && settings.favorite_dub) || "";
  ctx.state.privacy = { ...PRIVACY_DEFAULTS, ...(privacy || {}) };
}

/** Запрос к бэкенду: ctx.backendUrl + path (http(s)-адрес — как есть), с cookie; объект body, кроме
 *  FormData, — в JSON. Ответ — JSON или текст по content-type; не 2xx — Error со status и retryAfter. */
function _fetchJson(path, opts = {}) {
  const url = /^https?:/.test(path) ? path : (ctx.backendUrl + path);
  const init = { credentials: "include", ...opts };
  if (init.body && typeof init.body === "object" && !(init.body instanceof FormData)) {
    init.headers = { "content-type": "application/json", ...(init.headers || {}) };
    init.body = JSON.stringify(init.body);
  }
  return fetch(url, init).then(async r => {
    if (!r.ok) {
      const text = await r.text().catch(() => "");
      const err = new Error(`${r.status} ${text.slice(0, 200)}`);
      err.status = r.status;
      err.retryAfter = Number(r.headers.get("retry-after")) || 0;
      throw err;
    }
    const ct = r.headers.get("content-type") || "";
    return ct.includes("json") ? r.json() : r.text();
  });
}

// ==== auth actions ====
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

/** Сам удалил аккаунт (403 account_deleted со сроком restore_until): до какого числа его можно восстановить в
 *  соцсети */
function _deletedLoginMessage(body) {
  const until = Number((String(body).match(/"restore_until":(\d+)/) || [])[1]) || 0;
  const style = { day: "numeric", month: "long", year: "numeric" };
  const date = until ? new Date(until * 1000).toLocaleDateString("ru-RU", style).replace(/\s*г\.$/, "") : "";
  const when = date ? `До ${date} его` : "Его";
  return `Аккаунт удалён. ${when} можно восстановить в ${socialSiteName()} — потом войдите снова.`;
}

/** Текст ошибки входа по exc.status: 401/422 — неверный логин или пароль (при as_login — почта); 403 —
 *  вход по почте выключен, аккаунт удалён (со сроком восстановления) или заблокирован; 503 — вход
 *  недоступен или соцсеть не отвечает; 429 — через N мин (Retry-After, иначе 15); прочее — общий текст. */
function _loginErrorMessage(exc) {
  // С соцсетью вход только по почте — как на её сайте
  if (exc?.status === 401 || exc?.status === 422) return authConfig.as_login ? "Неправильная почта или пароль." : "Неправильный логин или пароль.";
  if (exc?.status === 403 && /password_login_disabled/.test(exc.message)) return "Вход по почте сейчас выключен.";
  if (exc?.status === 403 && /"code":"account_deleted"/.test(exc.message)) return _deletedLoginMessage(exc.message);
  if (exc?.status === 403) return "Аккаунт заблокирован.";
  // Вход через соцсеть выключен на сервере — пароль AsoPlay сам не проверяет
  if (exc?.status === 503 && /login_unavailable/.test(exc.message)) return "Вход временно недоступен.";
  if (exc?.status === 503) return `${socialSiteName()} не отвечает. Попробуйте войти чуть позже.`;
  if (exc?.status === 429) {
    const minutes = Math.max(1, Math.ceil((exc.retryAfter || 900) / 60));
    return `Слишком много попыток входа. Попробуйте снова через ${minutes} ${_plural(minutes, ["минуту", "минуты", "минут"])}.`;
  }
  return "Не удалось войти. Проверьте соединение и попробуйте снова.";
}

// ==== one-time localStorage migration ====
// Triggered after a successful login (and opportunistically when /my/favorites
// opens). Reads old av_favs / av_watch / av_ratings / av_dubs from this
// browser and offers to move them into the account. Per the playbook, this is
// a controlled one-shot — never the primary model for guests.
const LS_KEYS = ["av_favs", "av_watch", "av_ratings", "av_dubs", "av_autonext"];

/** Вошедшему — разовое предложение перенести старые гостевые данные из localStorage. Флаг
 *  av_import_offered_v1 ставится без вопроса, если переносить нечего или /account/import-marks
 *  уже отмечает перенос избранного или истории; иначе — полоса переноса (_showImportPrompt). */
export async function maybeOfferLocalImport() {
  if (!ctx.state.user) return;
  const flagKey = "av_import_offered_v1";
  if (localStorage.getItem(flagKey)) return;
  const blob = _collectLocalBlob();
  const total = blob.favorites.length + Object.keys(blob.watch).length
              + Object.keys(blob.ratings).length + Object.keys(blob.dub_prefs).length;
  if (total === 0) {
    localStorage.setItem(flagKey, "1");  // nothing to import, don't ask again
    return;
  }
  try {
    const marks = await _fetchJson("/account/import-marks");
    if (marks && (marks.favorites || marks.watch)) {
      localStorage.setItem(flagKey, "1");  // server already knows about this user's import
      return;
    }
  } catch (_) {}
  _showImportPrompt(blob, total, flagKey);
}

/** Тело для /account/import-localstorage из старых ключей av_favs, av_watch, av_ratings, av_dubs и
 *  av_autonext: favorites — список {mal_id, title, cover}, autonext — true, false или null. */
function _collectLocalBlob() {
  const parse = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key) || "") ?? fallback; }
    catch { return fallback; }
  };
  const favsObj = parse("av_favs", {});
  const favorites = Object.entries(favsObj).map(([id, v]) => ({
    mal_id: Number(id),
    title: v?.title || "",
    cover: v?.cover || "",
  }));
  return {
    favorites,
    watch: parse("av_watch", {}) || {},
    ratings: parse("av_ratings", {}) || {},
    dub_prefs: parse("av_dubs", {}) || {},
    autonext: localStorage.getItem("av_autonext") === "1" ? true
            : localStorage.getItem("av_autonext") === "0" ? false : null,
  };
}

/** Полоса .import-bar в body (total — число записей): «Не переносить» — флаг flagKey и полоса убрана;
 *  «Перенести» — POST blob в /account/import-localstorage, при успехе стирает LS_KEYS, ставит флаг,
 *  перечитывает личное и через 2,5 с убирает полосу; сбой — текст ошибки и повтор. */
function _showImportPrompt(blob, total, flagKey) {
  const bar = document.createElement("div");
  bar.className = "import-bar";
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "Перенос данных из браузера");
  bar.innerHTML = `
    <div class="import-bar-inner">
      <div class="import-bar-text">
        В этом браузере есть записи без аккаунта: ${total}. Это избранное, история и оценки. Перенести их в аккаунт?
      </div>
      <div class="import-bar-actions">
        <button type="button" class="ed-btn ed-btn--ghost ed-btn--sm" id="avImportNo">Не переносить</button>
        <button type="button" class="ed-btn ed-btn--primary ed-btn--sm" id="avImportYes">Перенести</button>
      </div>
    </div>`;
  document.body.appendChild(bar);

  document.querySelector("#avImportNo").addEventListener("click", () => {
    localStorage.setItem(flagKey, "1");
    bar.remove();
  });
  document.querySelector("#avImportYes").addEventListener("click", async () => {
    const btn = document.querySelector("#avImportYes");
    btn.disabled = true;
    btn.textContent = "Переносим…";
    try {
      const r = await _fetchJson("/account/import-localstorage", {
        method: "POST",
        body: blob,
      });
      // Clean up only after a successful import — so user never loses data
      // on a network blip.
      for (const k of LS_KEYS) localStorage.removeItem(k);
      localStorage.setItem(flagKey, "1");
      await _hydratePersonal();
      btn.textContent = `Перенесено: ${Object.values(r.imported || {}).reduce((a, b) => a + b, 0)}`;
      setTimeout(() => bar.remove(), 2500);
    } catch (exc) {
      btn.disabled = false;
      btn.textContent = "Попробовать ещё раз";
      const msg = document.createElement("div");
      msg.className = "import-bar-error";
      msg.textContent = `Не удалось перенести записи (${exc.message}). Повторите попытку.`;
      bar.querySelector(".import-bar-inner").appendChild(msg);
    }
  });
}

/** Выход: POST /auth/logout (сбой не мешает), realtime — заново гостем; сброс очередей прогресса,
 *  личного, «Продолжить как» и друзей тайтла, шапка гостя. Пока идёт — _signingOut, чтобы свой 4001
 *  не попал в _sessionEnded. */
export async function logout() {
  // Сервер закрывает сокет этой вкладки (4001) ещё до ответа: это свой выход, не «вход закрыли» (_sessionEnded)
  _signingOut = true;
  try {
    try { await _fetchJson("/auth/logout", { method: "POST" }); } catch (_) {}
    // Живое соединение было от имени человека — переподключаемся гостем
    realtime.restart();
    _clearProgressQueues();
    ctx.state.user = null;
    _resetPersonal();
    _asHintPromise = null;
    _dropTitleFriends();
    renderHeader();
  } finally {
    _signingOut = false;
  }
}

/** Адрес регистрации: register_url соцсети, иначе authConfig.register_url. */
export function registerUrl() {
  return authConfig.social?.register_url || authConfig.register_url;
}

/** Адрес сайта соцсети (social.site_url); нет — пустая строка. */
export function socialSiteUrl() {
  return authConfig.social?.site_url || "";
}
/** Название соцсети для текстов (social.site_name), по умолчанию «AnimeSocial». */
export function socialSiteName() {
  return authConfig.social?.site_name || "AnimeSocial";
}

// ==== header slot ====
let cleanupHeader = () => {};
/** Аватар EDDAS: буквы имени, пока не загрузилась картинка, — заблокированное или пропавшее фото не покажет
 *  значок битой картинки */
function _avatarHtml(user, size = "") {
  const name = user.name || user.handle || "А";
  const letter = Array.from(name.trim())[0]?.toUpperCase() || "А";
  return `<span class="ed-ava${size ? ` ${size}` : ""}" data-account-avatar><span class="ed-ava__initials">${esc(letter)}</span></span>`;
}

/** Подгружает картинку url (без referrer) и после загрузки ставит <img> во все [data-account-avatar]
 *  внутри root; пустой url или сбой загрузки — остаются инициалы. */
function _upgradeAvatars(root, url) {
  if (!url) return;
  const probe = new Image();
  probe.referrerPolicy = "no-referrer";
  probe.onload = () => {
    root.querySelectorAll("[data-account-avatar]").forEach(box => {
      box.innerHTML = `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer" />`;
    });
  };
  probe.src = url;
}

/** Разметка заметки с замком .ed-note.privacy-gate (скрыто приватностью) с текстом text;
 *  extraClass — дополнительный класс. */
function _privacyGate(text, extraClass = "") {
  return `<div class="ed-note privacy-gate${extraClass ? ` ${extraClass}` : ""}"><i class="fas fa-lock" aria-hidden="true"></i><div>${esc(text)}</div></div>`;
}

/** Путь к профилю: user.profile_path, иначе /@handle, без handle — /@profile<id>. */
function _profilePath(user) {
  return user.profile_path || ("/@" + (user.handle || ("profile" + user.id)));
}

/** Шапка #avAccountSlot, пункты #avNavPersonal и #avSheetPersonal, вкладка #avTabAccount по входу:
 *  гость — «Войти» и «Создать аккаунт»; вошедший — меню профиля с выходом, колокольчик при as_login.
 *  Слушатели document снимаются cleanupHeader при перерисовке; [data-social-link] ведут на соцсеть. */
export function renderHeader() {
  const slot = document.querySelector("#avAccountSlot");
  if (!slot) return;
  cleanupHeader();
  const user = ctx.state.user;
  const navPersonal = document.querySelector("#avNavPersonal");
  const sheetPersonal = document.querySelector("#avSheetPersonal");
  const tab = document.querySelector("#avTabAccount");
  document.querySelectorAll("[data-social-link]").forEach(a => { a.href = socialSiteUrl(); });

  if (!user) {
    slot.innerHTML = `
      <div class="app-header__actions app-header__actions--guest">
        <a class="ed-btn ed-btn--ghost" href="/login" data-nav="login">Войти</a>
        <a class="ed-btn ed-btn--primary app-guest-register" href="${esc(registerUrl())}" target="_blank" rel="noopener">
          <span class="app-guest-register__full">Создать аккаунт</span><span class="app-guest-register__short">Регистрация</span>
        </a>
      </div>`;
    if (navPersonal) { navPersonal.hidden = true; navPersonal.innerHTML = ""; }
    if (sheetPersonal) sheetPersonal.innerHTML = `
      <div class="ed-menu__divider" role="separator"></div>
      <a class="ed-menu__item" href="/login" data-nav="login"><i class="fas fa-right-to-bracket" aria-hidden="true"></i>Войти</a>
      <a class="ed-menu__item" href="${esc(registerUrl())}" target="_blank" rel="noopener"><i class="fas fa-user-plus" aria-hidden="true"></i>Создать аккаунт в ${esc(socialSiteName())}</a>`;
    if (tab) {
      tab.href = "/login";
      tab.dataset.nav = "login";
      tab.setAttribute("aria-label", "Войти");
      tab.innerHTML = `<i class="fas fa-right-to-bracket" aria-hidden="true"></i>`;
    }
    socialBell.unmount(true);
    ctx.setActive(activeSection() || null);
    return;
  }

  const name = user.name || user.email || "Аккаунт";
  const profile = _profilePath(user);
  // Друзья приходят из Anime Social — без входа через соцсеть разделу неоткуда их взять
  const friends = !!authConfig.as_login;
  slot.innerHTML = `
    ${friends ? `<div class="app-header__action app-bell" id="avSocialBell"></div>` : ""}
    <div class="app-header__action">
      <button type="button" class="app-user" id="avAccountBtn" aria-haspopup="menu" aria-expanded="false" aria-controls="avAccountDrop" aria-label="Меню профиля">
        ${_avatarHtml(user)}
        <span class="app-user__name">${esc(name)}</span>
        <i class="fas fa-chevron-down" aria-hidden="true"></i>
      </button>
      <div class="app-popover app-popover--menu" id="avAccountDrop" role="menu" aria-label="Меню профиля">
        <a class="app-menu__head" href="${esc(profile)}" data-nav="profile">${_avatarHtml(user)}<span><b>${esc(name)}</b><span>Мой профиль</span></span></a>
        <div class="ed-menu__divider" role="separator"></div>
        <a class="ed-menu__item" role="menuitem" href="/my/continue"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i>Продолжить просмотр</a>
        <a class="ed-menu__item" role="menuitem" href="/my/lists"><i class="fas fa-list" aria-hidden="true"></i>Списки</a>
        <a class="ed-menu__item" role="menuitem" href="/my/favorites"><i class="fas fa-star" aria-hidden="true"></i>Избранное</a>
        ${friends ? `<a class="ed-menu__item" role="menuitem" href="/my/friends"><i class="fas fa-user-group" aria-hidden="true"></i>Друзья</a>` : ""}
        <a class="ed-menu__item" role="menuitem" href="/my/settings"><i class="fas fa-gear" aria-hidden="true"></i>Настройки</a>
        <button type="button" class="ed-menu__item" role="menuitem" data-theme-cycle><i class="fas fa-circle-half-stroke" aria-hidden="true"></i>Тема<span class="app-menu__value" data-theme-label></span></button>
        <div class="ed-menu__divider" role="separator"></div>
        <a class="ed-menu__item" role="menuitem" href="${esc(socialSiteUrl())}" target="_blank" rel="noopener"><i class="fas fa-users" aria-hidden="true"></i>${esc(socialSiteName())}</a>
        <div class="ed-menu__divider" role="separator"></div>
        <button type="button" class="ed-menu__item" role="menuitem" data-logout><i class="fas fa-right-from-bracket" aria-hidden="true"></i>Выйти</button>
      </div>
    </div>`;
  if (navPersonal) {
    navPersonal.hidden = false;
    navPersonal.innerHTML = `
      <div class="app-nav__sep" role="separator"></div>
      <a class="app-nav__item" data-nav="my-continue" href="/my/continue"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i><span>Продолжить</span></a>
      <a class="app-nav__item" data-nav="my-lists" href="/my/lists"><i class="fas fa-list" aria-hidden="true"></i><span>Списки</span></a>
      <a class="app-nav__item" data-nav="my-favorites" href="/my/favorites"><i class="fas fa-star" aria-hidden="true"></i><span>Избранное</span></a>
      ${friends ? `<a class="app-nav__item" data-nav="my-friends" href="/my/friends"><i class="fas fa-user-group" aria-hidden="true"></i><span>Друзья</span></a>` : ""}
      <a class="app-nav__item" data-nav="profile" href="${esc(profile)}"><i class="fas fa-user" aria-hidden="true"></i><span>Мой профиль</span></a>`;
  }
  if (sheetPersonal) sheetPersonal.innerHTML = `
    <div class="ed-menu__divider" role="separator"></div>
    <a class="ed-menu__item" data-nav="my-continue" href="/my/continue"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i>Продолжить просмотр</a>
    <a class="ed-menu__item" data-nav="my-favorites" href="/my/favorites"><i class="fas fa-star" aria-hidden="true"></i>Избранное</a>
    ${friends ? `<a class="ed-menu__item" data-nav="my-friends" href="/my/friends"><i class="fas fa-user-group" aria-hidden="true"></i>Друзья</a>` : ""}
    <a class="ed-menu__item" data-nav="profile" href="${esc(profile)}"><i class="fas fa-user" aria-hidden="true"></i>Мой профиль</a>
    <a class="ed-menu__item" data-nav="my-settings" href="/my/settings"><i class="fas fa-gear" aria-hidden="true"></i>Настройки</a>
    <button type="button" class="ed-menu__item" data-logout><i class="fas fa-right-from-bracket" aria-hidden="true"></i>Выйти</button>`;
  if (tab) {
    tab.href = "/my/lists";
    tab.dataset.nav = "my-lists";
    tab.setAttribute("aria-label", "Списки");
    tab.innerHTML = `<i class="fas fa-list" aria-hidden="true"></i>`;
  }
  _upgradeAvatars(slot, user.avatar || "");
  syncThemeLabels();
  // Колокольчик Anime Social слева от аккаунта (js/account/social-bell.js); без входа через соцсеть чисел взять
  // неоткуда
  if (friends) socialBell.mount(slot.querySelector("#avSocialBell"), socialSiteUrl());
  else socialBell.unmount(true);

  const btn = document.querySelector("#avAccountBtn");
  const drop = document.querySelector("#avAccountDrop");
  const setOpen = (open) => {
    drop.classList.toggle("is-open", open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(!drop.classList.contains("is-open"));
  });
  // A link or a menu command closes the menu; the theme item keeps it open to show the new value.
  drop.addEventListener("click", (e) => {
    if (e.target.closest("a[href], [data-logout]")) setOpen(false);
  });
  const closeOutside = (e) => {
    if (!btn.contains(e.target) && !drop.contains(e.target)) setOpen(false);
  };
  const closeEscape = (e) => {
    if (e.key === "Escape" && drop.classList.contains("is-open")) {
      setOpen(false);
      btn.focus();
    }
  };
  const onLogout = async (e) => {
    if (!e.target.closest("[data-logout]")) return;
    await logout();
    ctx.nav("/");
  };
  document.addEventListener("click", closeOutside);
  document.addEventListener("keydown", closeEscape);
  document.addEventListener("click", onLogout);
  cleanupHeader = () => {
    document.removeEventListener("click", closeOutside);
    document.removeEventListener("keydown", closeEscape);
    document.removeEventListener("click", onLogout);
  };
  ctx.setActive(activeSection() || null);
}

// ==== store: personal data writes ====
// All functions are async; most return the updated local-cache value.
// Guests get a guest-gate popup and no state change.
//
// Списки и «Любимые» теперь в одной таблице aviev_user_lists:
//   - getListStatus / setListStatus — основной статус (watching/planned/…)
//   - hasFavorite / toggleFavorite / setFavorite — отдельный флаг is_favorite
// Сохраняем совместимые методы, чтобы старый UI-код не сломался.
export const store = {
  /** Запись тайтла в ctx.state.lists (статус, избранное, название, постер) или null. */
  getListEntry(malId) {
    return ctx.state.lists?.[String(malId)] || null;
  },
  /** Статус тайтла в списках (watching, planned, …) из ctx.state.lists или null. */
  getListStatus(malId) {
    return ctx.state.lists?.[String(malId)]?.status || null;
  },
  /** Ставит статус тайтла в списках (пустой — снять; meta — {title, cover}): гость — openGate("lists")
   *  и null; иначе запись в store сразу, PUT /account/lists/{malId}/status, ответ сервера её заменяет.
   *  Возвращает запись; сбой — откат и null. */
  async setListStatus(malId, status, meta = {}) {
    if (!ctx.state.user) { openGate("lists"); return null; }
    const key = String(malId);
    const prev = ctx.state.lists?.[key] || null;
    const next = {
      status: status || null,
      status_source: "manual",
      is_favorite: prev?.is_favorite || false,
      title: meta.title || prev?.title || "",
      cover: meta.cover || prev?.cover || "",
      at: Date.now(),
    };
    ctx.state.lists = ctx.state.lists || {};
    ctx.state.lists[key] = next;
    try {
      const out = await _fetchJson(`/account/lists/${malId}/status`, {
        method: "PUT",
        body: {
          status: status || null,
          title: meta.title || "",
          poster_url: meta.cover || "",
        },
      });
      if (out && out.mal_id) {
        ctx.state.lists[key] = {
          status: out.status,
          status_source: out.status_source,
          is_favorite: !!out.is_favorite,
          title: out.title || next.title,
          cover: out.poster_url || next.cover,
          at: Date.parse(out.updated_at || "") || Date.now(),
        };
      }
      return ctx.state.lists[key];
    } catch (_) {
      if (prev) ctx.state.lists[key] = prev;
      else delete ctx.state.lists[key];
      return null;
    }
  },

  /** Тайтл в избранном: флаг is_favorite его записи в ctx.state.lists. */
  hasFavorite(malId) {
    return !!ctx.state.lists?.[String(malId)]?.is_favorite;
  },
  /** Переключает избранное тайтла через setFavorite и возвращает его ответ. */
  async toggleFavorite(malId, meta = {}) {
    const on = !this.hasFavorite(malId);
    return this.setFavorite(malId, on, meta);
  },
  /** Ставит (on) или снимает избранное: гость — openGate("favorites") и false; иначе сразу правит
   *  ctx.state.lists и favorites, PUT /account/lists/{malId}/favorite. Возвращает on; сбой — откат и !on. */
  async setFavorite(malId, on, meta = {}) {
    if (!ctx.state.user) { openGate("favorites"); return false; }
    const key = String(malId);
    const prev = ctx.state.lists?.[key] || null;
    ctx.state.lists = ctx.state.lists || {};
    ctx.state.lists[key] = {
      status: prev?.status || null,
      status_source: prev?.status_source || "manual",
      is_favorite: !!on,
      title: meta.title || prev?.title || "",
      cover: meta.cover || prev?.cover || "",
      at: Date.now(),
    };
    // Синхронизируем state.favorites (деривация для старого UI).
    if (on) ctx.state.favorites[key] = { at: Date.now(), title: meta.title || "", cover: meta.cover || "" };
    else delete ctx.state.favorites[key];
    try {
      await _fetchJson(`/account/lists/${malId}/favorite`, {
        method: "PUT",
        body: { is_favorite: !!on, title: meta.title || "", poster_url: meta.cover || "" },
      });
    } catch (_) {
      // откат
      if (prev) ctx.state.lists[key] = prev;
      else delete ctx.state.lists[key];
      if (on) delete ctx.state.favorites[key];
      else if (prev?.is_favorite) {
        ctx.state.favorites[key] = { at: prev.at, title: prev.title, cover: prev.cover };
      }
      return !on ? true : false;
    }
    return !!on;
  },

  /** Авто-добавление в «Смотрю» и «Просмотрено» (on): сразу в ctx.state.autoAddLists, вошедшему — ещё
   *  PUT /account/settings вместе с текущим autonext; сбой молча пропускается. */
  async setAutoAddLists(on) {
    ctx.state.autoAddLists = !!on;
    if (!ctx.state.user) return;
    try {
      await _fetchJson("/account/settings", {
        method: "PUT",
        body: {
          autonext: !!ctx.state.autoNext,
          auto_add_lists: !!on,
        },
      });
    } catch (_) {}
  },

  /** Только вошедшему: сливает patch в ctx.state.privacy и шлёт весь объект в PUT /account/privacy;
   *  сбой молча пропускается, без отката. */
  async setPrivacy(patch) {
    if (!ctx.state.user) return;
    ctx.state.privacy = { ...ctx.state.privacy, ...patch };
    try {
      await _fetchJson("/account/privacy", {
        method: "PUT",
        body: { ...ctx.state.privacy },
      });
    } catch (_) {}
  },

  /** Прогресс плеера в POST /account/lists/progress-event (гость — null): entry ответа — в store,
   *  при авто-правиле или новом статусе — событие av:list-updated; от 5 мин или 92% серии прогресс
   *  пишется и в ctx.state.watch. Возвращает ответ сервера, сбой — null. */
  async sendProgressEvent(payload) {
    if (!ctx.state.user) return null;
    try {
      const r = await _fetchJson("/account/lists/progress-event", {
        method: "POST", body: payload,
      });
      if (r && r.entry && r.entry.mal_id) {
        const key = String(r.entry.mal_id);
        ctx.state.lists = ctx.state.lists || {};
        const prev = ctx.state.lists[key];
        ctx.state.lists[key] = _storeListEntry(r.entry, prev);
        // Если сервер применил авто-правила (watching через 10 мин, completed
        // на последней серии, …) — бросаем событие, чтобы страница аниме могла
        // мгновенно перерисовать list-picker и отразить новый статус без
        // перезагрузки.
        const statusChanged = prev?.status !== r.entry.status;
        if ((r.applied && r.applied.length) || statusChanged) {
          window.dispatchEvent(new CustomEvent("av:list-updated", {
            detail: {
              mal_id: Number(r.entry.mal_id),
              applied: r.applied || [],
              entry: ctx.state.lists[key],
            },
          }));
        }
      }
      // Live-синхронизация state.watch: когда пользователь перевалил 5-мин
      // порог, сервер создаёт/обновляет aviev_watch_history — локальный state
      // должен увидеть это сразу, без рефреша. Раньше state.watch обновлялся
      // только при hydrate, и «Продолжить просмотр» показывал устаревшие данные.
      if (_historyQualifiedProgress(payload.seconds, payload.duration)) {
        ctx.state.watch = ctx.state.watch || {};
        const key = String(payload.mal_id);
        const prev = ctx.state.watch[key] || {};
        ctx.state.watch[key] = {
          ...prev,
          at: Date.now(),
          ep: payload.episode_num,
          time: payload.seconds,
          duration: payload.duration,
          total: payload.episodes_total || prev.total || 0,
          title: prev.title || payload.title || "",
          cover: prev.cover || payload.poster_url || "",
        };
      }
      return r;
    } catch (_) { return null; }
  },

  getRating(malId) { return Number(ctx.state.ratings[String(malId)] || 0); },
  /** Оценка score тайтла malId — сразу в state.ratings, затем PUT /account/ratings/{id}; при сбое
   *  оценка из state удаляется (прежняя не возвращается), но возврат всё равно score. Без оценки
   *  (0, пусто) — удаление из state и DELETE (сбой молча), возврат 0; гостю — окно входа «ratings» и 0. */
  async setRating(malId, score) {
    if (!ctx.state.user) { openGate("ratings"); return 0; }
    const key = String(malId);
    if (!score) {
      delete ctx.state.ratings[key];
      try { await _fetchJson(`/account/ratings/${malId}`, { method: "DELETE" }); } catch (_) {}
      return 0;
    }
    ctx.state.ratings[key] = score;
    try {
      await _fetchJson(`/account/ratings/${malId}`, { method: "PUT", body: { score } });
    } catch (_) { delete ctx.state.ratings[key]; }
    return score;
  },

  getDubPref(malId) { return ctx.state.dubPrefs[String(malId)] || null; },
  /** Ключ озвучки norm, выбранной на тайтле malId, — сразу в state.dubPrefs. Вошедшему — ещё
   *  PUT /account/dub-prefs/{id} (сбой молча), гостю — в этот браузер: av_guest_dubs, до 300 тайтлов. */
  async setDubPref(malId, norm) {
    const id = String(malId);
    ctx.state.dubPrefs[id] = norm;
    if (!ctx.state.user) { _rememberGuestDub(id, norm); return; }
    try {
      await _fetchJson(`/account/dub-prefs/${malId}`, { method: "PUT", body: { dub_norm: norm } });
    } catch (_) {}
  },

  // Любимая озвучка из настроек: сразу в состоянии; сбой сохранения — прежняя и исключение для строки настроек
  getFavoriteDub() { return ctx.state.favoriteDub || ""; },
  /** Любимая озвучка name — сразу в state.favoriteDub; вошедшему — ещё PUT /account/settings
   *  { favorite_dub }: сбой возвращает прежнее значение и пробрасывает исключение; гостю — только state. */
  async setFavoriteDub(name) {
    const before = ctx.state.favoriteDub || "";
    ctx.state.favoriteDub = name;
    if (!ctx.state.user) return;
    try {
      await _fetchJson("/account/settings", { method: "PUT", body: { favorite_dub: name } });
    } catch (err) {
      ctx.state.favoriteDub = before;
      throw err;
    }
  },

  getAutoNext() { return !!ctx.state.autoNext; },
  /** Автопереход на следующую серию (on) — сразу в state.autoNext; вошедшему — ещё
   *  PUT /account/settings { autonext } (сбой молча, state не откатывается). */
  async setAutoNext(on) {
    ctx.state.autoNext = !!on;
    if (!ctx.state.user) return;
    try { await _fetchJson("/account/settings", { method: "PUT", body: { autonext: !!on } }); }
    catch (_) {}
  },

  getWatch(malId) { return ctx.state.watch[String(malId)] || null; },
  /** Запись state.watch тайтла malId, если она на той же серии ep (сравнение ===); иначе null. */
  getProgress(malId, ep) {
    const w = ctx.state.watch[String(malId)];
    return w && w.ep === ep ? w : null;
  },
  /** Завести или освежить запись тайтла malId в state.watch, без сервера: at — сейчас, серия — ep
   *  (иначе прежняя или 1); название, постер, позиция, длительность и total — прежние, если были,
   *  иначе title, cover, 0, 0 и total. Гостю — ничего; возврат — новая запись. */
  async ensureWatchEntry(malId, title, cover, ep, total = 0) {
    if (!ctx.state.user) return; // guests don't get account history
    const key = String(malId);
    const existing = ctx.state.watch[key];
    const ent = {
      at: Date.now(),
      ep: ep || (existing && existing.ep) || 1,
      title: (existing && existing.title) || title || "",
      cover: (existing && existing.cover) || cover || "",
      time: (existing && existing.time) || 0,
      duration: (existing && existing.duration) || 0,
      total: (existing && existing.total) || total || 0,
    };
    ctx.state.watch[key] = ent;
    return ent;
  },
  /** Позиция серии ep (time из dur) — сразу в запись state.watch тайтла malId, на сервер — через
   *  _debouncedProgress: PUT /account/progress/{id} после 8 с без новых вызовов. Гостю и без записи
   *  в state.watch (её заводит ensureWatchEntry) — ничего. */
  async saveProgress(malId, ep, time, dur) {
    if (!ctx.state.user) return;
    const key = String(malId);
    const w = ctx.state.watch[key];
    if (!w) return; // no entry = never confirmed as "watching" (10-sec guard elsewhere)
    const updated = { ...w, ep, time, duration: dur, at: Date.now() };
    ctx.state.watch[key] = updated;
    // Debounced: we only hit the network every ~8 s per title to keep the
    // server light, but we always carry the latest value in memory.
    _debouncedProgress(malId, ep, time, dur, updated);
  },
  /** Убрать тайтл malId из истории просмотра: сразу из state.watch, затем DELETE /account/history/{id}
   *  (сбой молча, state не откатывается). Гостю — ничего. */
  async removeWatch(malId) {
    if (!ctx.state.user) return;
    delete ctx.state.watch[String(malId)];
    try { await _fetchJson(`/account/history/${malId}`, { method: "DELETE" }); } catch (_) {}
  },
  /** Снять отметку просмотра с серии ep: ждущий PUT прогресса тайтла отменяется, затем
   *  DELETE /account/progress/{id}/{ep} (сбой — исключение); ответ переписывает state.watch, state.lists
   *  и state.favorites (нет записи — удаляет), шлёт av:list-updated; возврат — ответ, гостю — null. */
  async markEpisodeUnwatched(malId, ep) {
    if (!ctx.state.user) return null;
    const key = String(malId);
    const queued = _progressQueues.get(key);
    if (queued) {
      clearTimeout(queued.timer);
      _progressQueues.delete(key);
    }

    const r = await _fetchJson(`/account/progress/${malId}/${ep}`, { method: "DELETE" });
    if (r?.watch) {
      ctx.state.watch[key] = {
        at: Date.parse(r.watch.updated_at || "") || Date.now(),
        title: r.watch.title || "",
        cover: r.watch.poster_url || "",
        ep: r.watch.last_episode || 1,
        time: r.watch.episode_seconds || 0,
        duration: r.watch.episode_duration || 0,
        total: r.watch.episodes_total || 0,
      };
    } else {
      delete ctx.state.watch[key];
    }

    ctx.state.lists = ctx.state.lists || {};
    ctx.state.favorites = ctx.state.favorites || {};
    if (r?.entry) {
      const prev = ctx.state.lists[key] || {};
      ctx.state.lists[key] = {
        status: r.entry.status,
        status_source: r.entry.status_source,
        is_favorite: !!r.entry.is_favorite,
        title: r.entry.title || prev.title || "",
        cover: r.entry.poster_url || prev.cover || "",
        at: Date.parse(r.entry.updated_at || r.entry.added_at || "") || Date.now(),
      };
      if (r.entry.is_favorite) {
        ctx.state.favorites[key] = {
          at: ctx.state.lists[key].at,
          title: ctx.state.lists[key].title,
          cover: ctx.state.lists[key].cover,
        };
      } else {
        delete ctx.state.favorites[key];
      }
    } else {
      delete ctx.state.lists[key];
      delete ctx.state.favorites[key];
    }

    window.dispatchEvent(new CustomEvent("av:list-updated", {
      detail: { mal_id: Number(malId), action: "episode-unwatched", entry: r?.entry || null },
    }));
    return r;
  },
  /** Очистить всю историю просмотра: DELETE /account/history, при успехе state.watch пуст.
   *  Возврат — ответ сервера или { ok: true }; сбой (state не тронут) и гость — { ok: false }. */
  async clearAllHistory() {
    if (!ctx.state.user) return { ok: false };
    try {
      const r = await _fetchJson(`/account/history`, { method: "DELETE" });
      ctx.state.watch = {};
      return r || { ok: true };
    } catch (_) { return { ok: false }; }
  },
};

const _progressQueues = new Map();

/** Отменить все ждущие PUT прогресса (_progressQueues): неотправленная позиция не уйдёт ни по
 *  таймеру, ни при закрытии вкладки. Вызывается при выходе (logout). */
function _clearProgressQueues() {
  for (const q of _progressQueues.values()) clearTimeout(q.timer);
  _progressQueues.clear();
}

/** Отложенный PUT /account/progress/{id}: позиция ep, time, dur и название, постер, total из записи w
 *  уходят через 8 с после последнего вызова по тайтлу (прежний таймер снимается); сбой молча. Ждущий
 *  запрос — в _progressQueues: при закрытии вкладки beforeunload шлёт позицию из state.watch. */
function _debouncedProgress(malId, ep, time, dur, w) {
  const key = String(malId);
  const prev = _progressQueues.get(key);
  if (prev) clearTimeout(prev.timer);
  const flush = async () => {
    _progressQueues.delete(key);
    try {
      await _fetchJson(`/account/progress/${malId}`, {
        method: "PUT",
        body: {
          episode_num: ep,
          seconds: time,
          duration: dur,
          title: w.title || "",
          poster_url: w.cover || "",
          episodes_total: w.total || 0,
        },
      });
    } catch (_) { /* network hiccup — we'll retry on next timeupdate */ }
  };
  _progressQueues.set(key, { timer: setTimeout(flush, 8000) });
}

// Flush on tab close so the last 0-8 s of progress doesn't vanish.
window.addEventListener("beforeunload", () => {
  for (const [key, q] of _progressQueues.entries()) {
    clearTimeout(q.timer);
    // We can't await in beforeunload — fire-and-forget via keepalive.
    try {
      const w = ctx?.state?.watch?.[key];
      if (!w) continue;
      fetch(`${ctx.backendUrl}/account/progress/${key}`, {
        method: "PUT",
        credentials: "include",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          episode_num: w.ep,
          seconds: w.time,
          duration: w.duration,
          title: w.title || "",
          poster_url: w.cover || "",
          episodes_total: w.total || 0,
        }),
      });
    } catch (_) {}
  }
});

// ==== guest gate ====
let _gateEl = null;

/** Окно EDDAS: по центру на широком экране, на телефоне — лист снизу, который смахивают пальцем. scroll —
 *  селектор списка внутри, который прокручивается под пальцем (лист тогда тянется, только когда список у верха) */
function _openDialog(className, inner, { onClose, label, scroll } = {}) {
  const wrap = document.createElement("div");
  wrap.className = `av-dialog ${className}`;
  wrap.innerHTML = `
    <div class="av-dialog__scrim" data-dialog-close></div>
    <div class="ed-dialog av-dialog__panel" role="dialog" aria-modal="true" ${label ? `aria-labelledby="${label}"` : ""}>
      <div class="app-sheet__grip av-dialog__grip" aria-hidden="true"></div>
      ${inner}
    </div>`;
  const opener = document.activeElement;
  const previousOverflow = document.body.style.overflow;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey);
    document.body.style.overflow = previousOverflow;
    wrap.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    onClose?.();
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  wrap.addEventListener("click", (e) => { if (e.target.closest("[data-dialog-close]")) close(); });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(wrap);
  document.body.style.overflow = "hidden";
  const panel = wrap.querySelector(".av-dialog__panel");
  SheetDrag.bind(panel, {
    scrim: wrap.querySelector(".av-dialog__scrim"),
    active: () => window.matchMedia("(max-width: 767px)").matches,
    close,
    scroll,
  });
  (panel.querySelector("[autofocus]") || panel.querySelector(".ed-btn, button"))?.focus({ preventScroll: true });
  return { el: wrap, close };
}

/** Вход через Anime Social — полный переход на сервер (/auth/as/start), а не SPA-маршрут:
 *  абсолютный адрес перехватчик ссылок пропускает */
function _asLoginUrl(next) {
  const target = next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
  return new URL(`${ctx.backendUrl || ""}/auth/as/start?next=${encodeURIComponent(target)}`, location.href).href;
}

// Кто вошёл в Anime Social в этом браузере: соцсеть отвечает по своей cookie входа, а читать ответ
// (CORS) можно только сайтам-клиентам. Пользователь соцсети, false — не вошёл, null — неизвестно.
let _asHintPromise = null;
/** Кто вошёл в соцсеть в этом браузере: GET {as_api_url}/auth/web/session с её cookie, ждём до 3 с.
 *  Пользователь соцсети; false — не вошёл или удалил аккаунт; null — нет as_login/as_api_url
 *  или ответа. Промис один на вкладку, его сбрасывают выход и закрытый вход (_sessionEnded). */
function _asHint() {
  if (!authConfig.as_login || !authConfig.as_api_url) return Promise.resolve(null);
  if (!_asHintPromise) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    _asHintPromise = fetch(`${authConfig.as_api_url}/auth/web/session`, { credentials: "include", signal: ctrl.signal })
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (!j?.ok || !j.data) return null;
        // Сам удалил аккаунт — подсказки нет: она привела бы на экран соцсети «Аккаунт удалён»
        return j.data.logged_in && j.data.user?.id && !j.data.user.deleted ? j.data.user : false;
      })
      .catch(() => null)
      .finally(() => clearTimeout(timer));
  }
  return _asHintPromise;
}

/** Имя пользователя соцсети для подсказки и входа: «Имя Фамилия», иначе alias, иначе «Пользователь». */
function _asUserName(user) {
  return `${user.first_name || ""} ${user.last_name || ""}`.trim() || user.alias || "Пользователь";
}

/** Адрес аватара пользователя соцсети: medium, иначе small, иначе original; нет — пустая строка. */
function _asUserAvatar(user) {
  return user.avatar?.medium || user.avatar?.small || user.avatar?.original || "";
}

// «Имя Фамилия, это вы?» — гостю, который вошёл в Anime Social. «Нет» не спрашивает этот аккаунт 30 дней
const AS_HINT_DISMISS_KEY = "av_as_hint_dismissed";
const AS_HINT_DISMISS_DAYS = 30;

/** Аккаунту uid на подсказке «это вы?» ответили «Нет» и срок не вышел (av_as_hint_dismissed
 *  { uid, until } в localStorage); другой uid, нет записи или сбой чтения — false. */
function _asHintDismissed(uid) {
  try {
    const saved = JSON.parse(localStorage.getItem(AS_HINT_DISMISS_KEY) || "null");
    return !!saved && saved.uid === uid && saved.until > Date.now();
  } catch (_) { return false; }
}

/** Запомнить «Нет» на подсказке для аккаунта uid на 30 дней: av_as_hint_dismissed { uid, until }
 *  в localStorage; запись одна — прежний аккаунт затирается, сбой записи молча. */
function _dismissAsHint(uid) {
  try { localStorage.setItem(AS_HINT_DISMISS_KEY, JSON.stringify({ uid, until: Date.now() + AS_HINT_DISMISS_DAYS * 864e5 })); } catch (_) {}
}

/** Гостю, вошедшему в соцсеть (_asHint), — карточка .as-hint «Имя, это вы?» в body: «Продолжить»
 *  ведёт на /auth/as/start с возвратом на страницу, открытую при нажатии, «Нет» прячет её на 30 дней.
 *  Не показывается на /login, при выключенном входе через соцсеть, после «Нет» и второй раз. */
async function maybeOfferAsAccount() {
  if (ctx.state.user || !_socialLogin() || location.pathname.startsWith("/login")) return;
  const user = await _asHint();
  if (!user || ctx.state.user || _asHintDismissed(user.id) || location.pathname.startsWith("/login")) return;
  if (document.querySelector(".as-hint")) return;
  const name = _asUserName(user);
  const site = socialSiteName();
  const card = document.createElement("section");
  card.className = "as-hint";
  card.setAttribute("aria-label", `Вход через ${site}`);
  card.innerHTML = `
    ${_avatarHtml({ name })}
    <div class="as-hint__body">
      <p class="as-hint__title">${esc(name)}, это вы?</p>
      <p class="as-hint__text">Продолжить под этим аккаунтом ${esc(site)}?</p>
      <div class="as-hint__actions">
        <a class="ed-btn ed-btn--primary ed-btn--sm" href="${esc(_asLoginUrl(location.pathname + location.search))}" data-hint-yes>Продолжить</a>
        <button type="button" class="ed-btn ed-btn--ghost ed-btn--sm" data-hint-no>Нет</button>
      </div>
    </div>`;
  document.body.appendChild(card);
  _upgradeAvatars(card, _asUserAvatar(user));
  // Возврат — на страницу, открытую в момент нажатия: по сайту могли перейти после показа
  card.querySelector("[data-hint-yes]").addEventListener("click", e => {
    e.currentTarget.href = _asLoginUrl(location.pathname + location.search);
  });
  card.querySelector("[data-hint-no]").addEventListener("click", () => {
    _dismissAsHint(user.id);
    card.remove();
  });
}

const AS_LOGIN_ERRORS = {
  denied: site => `Вход отменён на странице ${site}.`,
  expired: site => `Время на вход истекло. Нажмите «Войти через ${site}» ещё раз.`,
  banned: site => `Аккаунт заблокирован в ${site}.`,
  // Сам удалил аккаунт: восстановить — в соцсети, потом войти снова (срока в адресе нет)
  deleted: site => `Аккаунт удалён в ${site}. Его можно восстановить там — потом войдите снова.`,
  error: site => `Не удалось войти через ${site}. Попробуйте ещё раз или войдите по логину и паролю.`,
  // Вошедший в AsoPlay связывал аккаунт, а в соцсети открыт чужой
  other: site => `В ${site} сейчас открыт другой аккаунт. Войдите там под своим и повторите.`,
  // Вход через соцсеть выключили в её панели, пока человек нажимал кнопку
  disabled: site => `Вход через ${site} сейчас выключен. Войдите по почте и паролю.`,
};

/** Окно «только для вошедших» с текстами _gateCopy(kind): «Создать аккаунт» (регистрация в соцсети,
 *  новая вкладка) и «Войти через …» (/auth/as/start с возвратом сюда), а при выключенном входе
 *  через соцсеть — «Войти» (/login). Прежнее окно закрывается, новое запоминается в _gateEl. */
export function openGate(kind) {
  const copy = _gateCopy(kind);
  closeGate();
  const here = location.pathname + location.search;
  const social = _socialLogin();
  const loginAction = social
    ? `<a class="ed-btn ed-btn--primary" href="${esc(_asLoginUrl(here))}" autofocus>Войти через ${esc(socialSiteName())}</a>`
    : `<a class="ed-btn ed-btn--primary" href="/login" data-dialog-close autofocus>Войти</a>`;
  const dialog = _openDialog("gate-overlay", `
    <button type="button" class="ed-iconbtn av-dialog__close gate-close" aria-label="Закрыть" title="Закрыть" data-dialog-close><i class="fas fa-xmark" aria-hidden="true"></i></button>
    <h2 class="ed-dialog__title" id="avGateTitle">${esc(copy.title)}</h2>
    <p class="ed-dialog__text">${copy.body}</p>
    <ul class="gate-points">
      ${copy.points.map(p => `<li><i class="fas fa-check" aria-hidden="true"></i>${esc(p)}</li>`).join("")}
    </ul>
    <div class="ed-dialog__actions${social ? " gate-actions--stack" : ""}">
      <a class="ed-btn ed-btn--secondary" href="${esc(registerUrl())}" target="_blank" rel="noopener">Создать аккаунт</a>
      ${loginAction}
    </div>`, { label: "avGateTitle", onClose: () => { _gateEl = null; } });
  _gateEl = dialog;
}

/** Закрыть окно входа (_gateEl), если оно открыто; роутер app.js зовёт это на каждом переходе. */
export function closeGate() {
  if (_gateEl) { const gate = _gateEl; _gateEl = null; gate.close(); }
}

/** Тексты окна входа для kind (favorites, lists, settings, ratings, comments, history, watching,
 *  friends, report, progress): { title, body, points }; body — HTML, openGate его не экранирует.
 *  Неизвестный kind — тексты favorites. */
function _gateCopy(kind) {
  const presets = {
    favorites: {
      title: "Избранное — только для вошедших",
      body: "После входа тайтлы, которые вы отметили звёздочкой, сохранятся в вашем аккаунте и будут доступны с любого устройства.",
      points: [
        "Синхронизация между устройствами",
        "Личный список, виден только вам",
        "Быстрый переход с любой страницы",
      ],
    },
    lists: {
      title: "Списки — только для вошедших",
      body: "Чтобы размечать тайтлы статусами «Смотрю», «В Планах», «Просмотрено» и т.д., нужна авторизация.",
      points: [
        "Статус в один клик со страницы аниме",
        "Авто-попадание в «Смотрю» после 10 минут",
        "Отдельный раздел «Списки» в аккаунте",
      ],
    },
    settings: {
      title: "Настройки — только для вошедших",
      body: "Настройки (приватность, автодобавление) хранятся в аккаунте — войдите, чтобы их менять.",
      points: ["Сохранение на сервере", "Общие для всех устройств"],
    },
    ratings: {
      title: "Оценки — для вошедших",
      body: "Чтобы ваша оценка сохранялась и показывалась рядом с публичным рейтингом MyAnimeList, нужна авторизация.",
      points: ["Сохраняется в вашем аккаунте", "Можно менять в любой момент"],
    },
    comments: {
      title: "Чат серии — для вошедших",
      body: "Писать в чат, отвечать и отмечать «Нравится» можно после входа.",
      points: ["Комментарий встаёт на минуту серии", "Об ответах приходит уведомление"],
    },
    history: {
      title: "История просмотра — для вошедших",
      body: "После входа сайт запомнит серию и позицию, на которой вы остановились, и продолжит с того же места на любом устройстве.",
      points: [
        "Продолжение с той же серии и минуты",
        "Отдельная страница «Смотрю»",
        "Работает даже после перезагрузки",
      ],
    },
    watching: {
      title: "Список «Смотрю» — для вошедших",
      body: "Чтобы отслеживать, что вы сейчас смотрите, и не терять место в серии — авторизуйтесь. Вся персональная история живёт в аккаунте.",
      points: ["Актуальный список сериалов", "Кнопка «Продолжить смотреть»"],
    },
    friends: {
      title: "Друзья — для вошедших",
      body: `Друзья приходят из ${esc(socialSiteName())}: после входа здесь видно, кто из них сейчас на AsoPlay, кто в сети и что смотрит.`,
      points: ["Кто на AsoPlay и что смотрит", `Кто в сети в ${socialSiteName()}`, "Друзья на странице тайтла"],
    },
    report: {
      title: "Жалобы — для вошедших",
      body: "Сообщить, что видео не работает, можно после входа — как и жалобы на сайте соцсети: так модераторы разберутся быстрее и без спама.",
      points: ["Модераторы видят серию, озвучку и источник", "Одна кнопка прямо в плеере"],
    },
    progress: {
      title: "Сохранение позиции — для вошедших",
      body: "Мы не храним позицию в серии для гостей — это было бы обманом: на другом устройстве она бы всё равно не работала. Войдите, чтобы сохранение было настоящим.",
      points: ["Позиция и выбранная серия", "Синхронизация между устройствами"],
    },
  };
  return presets[kind] || presets.favorites;
}

// ==== «Не работает» в плеере ====
// Окно — как жалоба на сайте Anime Social (design/EDDAS/report/box.tpl): причина, комментарий, «Отправить жалобу».
// С жалобой уходит то, что сейчас в плеере: серия, озвучка, источник и хост плеера — модераторы в разделе
// «AsoPlay» панели видят, что именно не работает.
let _reportKinds = null;

/** Причины жалобы на видео: GET /reports/kinds, промис один на вкладку. Сбой — запасной ответ
 *  («Видео не запускается», «Другое», text_max 300), а следующий вызов спросит сервер снова. */
function _loadReportKinds() {
  if (!_reportKinds) {
    _reportKinds = _fetchJson("/reports/kinds").catch(() => {
      _reportKinds = null;
      return { kinds: [{ code: "no_video", title: "Видео не запускается" }, { code: "other", title: "Другое" }], text_max: 300 };
    });
  }
  return _reportKinds;
}

/** Окно «Что не так с видео?»: причина и комментарий вместе с report из плеера ({ malId, episode,
 *  dub, source, player }) — в POST /reports; 401 — окно входа, 429 и сбой — текст в окне, успех —
 *  «Жалоба отправлена». Причины — из /reports/kinds; гостю — сразу окно входа «report». */
export async function openVideoReport(report) {
  if (!ctx.state.user) { openGate("report"); return; }
  const { kinds, text_max: textMax = 300 } = await _loadReportKinds();
  const shown = [report.episode ? `${report.episode} серия` : "", report.dub, report.sourceName].filter(Boolean).join(" · ");
  const dialog = _openDialog("report-overlay", `
    <button type="button" class="ed-iconbtn av-dialog__close" aria-label="Закрыть" title="Закрыть" data-dialog-close><i class="fas fa-xmark" aria-hidden="true"></i></button>
    <h2 class="ed-dialog__title" id="avReportTitle">Что не так с видео?</h2>
    <div class="report-box">
      <p class="report-box__hint">Модераторы проверят и починят. Вместе с жалобой уйдёт, что сейчас в плеере${shown ? `: ${esc(shown)}` : ""}.</p>
      <div class="report-box__reasons" role="radiogroup" aria-label="Что не так">
        ${kinds.map((k, i) => `<label class="ed-check report-box__reason"><input type="radio" name="report_reason" value="${esc(k.code)}"${i === 0 ? " checked" : ""}><span class="ed-check__text">${esc(k.title)}</span></label>`).join("")}
      </div>
      <div class="ed-field report-box__field">
        <label class="ed-field__label" for="avReportText">Комментарий</label>
        <textarea class="ed-textarea" id="avReportText" rows="3" maxlength="${Number(textMax) || 300}" placeholder="Необязательно: что именно не так"></textarea>
        <div class="ed-field__note is-error" id="avReportNote" role="alert"></div>
      </div>
    </div>
    <div class="ed-dialog__actions">
      <button type="button" class="ed-btn ed-btn--ghost" data-dialog-close>Отмена</button>
      <button type="button" class="ed-btn ed-btn--primary" id="avReportSend">Отправить жалобу</button>
    </div>`, { label: "avReportTitle" });
  const wrap = dialog.el;
  const send = wrap.querySelector("#avReportSend");
  const note = wrap.querySelector("#avReportNote");
  send.addEventListener("click", async () => {
    send.disabled = true;
    note.textContent = "";
    try {
      await _fetchJson("/reports", { method: "POST", body: {
        mal_id: report.malId, episode: report.episode || null, dub: report.dub || "", source: report.source || "",
        player: report.player || "", kind: wrap.querySelector('input[name="report_reason"]:checked')?.value || "other",
        text: wrap.querySelector("#avReportText").value,
      } });
    } catch (exc) {
      send.disabled = false;
      if (exc.status === 401) { dialog.close(); openGate("report"); return; }
      note.textContent = exc.status === 429
        ? "Слишком много жалоб за час. Попробуйте позже."
        : "Не удалось отправить жалобу. Попробуйте ещё раз.";
      return;
    }
    const panel = wrap.querySelector(".av-dialog__panel");
    panel.innerHTML = `
      <h2 class="ed-dialog__title" id="avReportTitle">Жалоба отправлена</h2>
      <p class="ed-dialog__text">Спасибо! Модераторы посмотрят, что с видео. Пока можно выбрать другую озвучку — у неё бывает другой источник.</p>
      <div class="ed-dialog__actions"><button type="button" class="ed-btn ed-btn--primary" data-dialog-close>Готово</button></div>`;
    panel.querySelector("[data-dialog-close]")?.focus({ preventScroll: true });
  });
}

// ==== views (rendered by the app router) ====
/** Страница входа (/login): кнопка соцсети («Продолжить как …», если человек уже вошёл в неё) и форма почты с
 *  паролем — какие из них, решает панель; после входа — на страницу из next */
export async function viewLogin(params) {
  ctx.setActive("login");
  document.querySelector(".as-hint")?.remove();
  const next = params.get("next") || "/";
  const site = esc(socialSiteName());
  const asLogin = !!authConfig.as_login;
  // Какие способы входа включены в панели Anime Social: кнопка соцсети, форма почты или оба
  const social = _socialLogin();
  const password = siteState.login().password;
  const asError = AS_LOGIN_ERRORS[params.get("as")]?.(socialSiteName()) || "";
  // Вошедшему в Anime Social — кнопка с его именем, остальным — сразу почта. Соцсеть отвечает быстро,
  // но ждать её дольше 0,7 секунды не будем: без ответа показываем кнопку без имени
  const asUser = social ? await Promise.race([_asHint(), new Promise(r => setTimeout(() => r(null), 700))]) : null;
  if (!location.pathname.startsWith("/login")) return;  // за время ожидания ушли на другую страницу
  const firstView = !social ? "mail" : !password ? "as" : (asUser === false && !asError) ? "mail" : "as";
  ctx.outlet.innerHTML = `
    <div class="auth">
      <aside class="auth__hero">
        <span class="auth__wordmark">AsoPlay</span>
        <div class="auth__hero-body">
          <h1 class="auth__headline">Аниме онлайн в русской озвучке</h1>
          <p class="auth__lead">Войдите аккаунтом ${site}: списки, история просмотра и оценки будут на всех ваших устройствах.</p>
        </div>
        <nav class="auth__links" aria-label="Ссылки">
          <a href="${esc(socialSiteUrl())}" target="_blank" rel="noopener">${site}</a>
          <a href="/">Каталог без входа</a>
        </nav>
      </aside>
      <div class="auth__main">
        <div class="auth__box">
          <div class="auth__brand">
            <span class="auth__wordmark">AsoPlay</span>
            <p class="auth__brand-lead">Аниме онлайн в русской озвучке</p>
          </div>
          <h2 class="auth__title">Вход</h2>
          ${!social && !password ? `<div class="ed-note ed-note--warning" role="status"><i class="fas fa-lock" aria-hidden="true"></i><div>Вход сейчас выключен. Попробуйте чуть позже.</div></div>` : ""}
          ${social ? `
          <div class="auth-view" data-auth-view="as" ${firstView === "as" ? "" : "hidden"}>
            <p class="auth__sub">${asUser ? `Вы уже вошли в ${site}: продолжите под этим аккаунтом.` : `Если вы уже вошли в ${site}, вход займёт одно нажатие.`}</p>
            <a class="ed-btn ed-btn--primary ed-btn--lg ed-btn--block auth-as" href="${esc(_asLoginUrl(next))}">${asUser
              ? `${_avatarHtml({ name: _asUserName(asUser) }, "auth-as__ava")}<span class="auth-as__label">Продолжить как ${esc(_asUserName(asUser))}</span>`
              : `<i class="fas fa-right-to-bracket" aria-hidden="true"></i><span class="auth-as__label">Войти через ${site}</span>`}</a>
            ${asError ? `<div class="ed-note ed-note--danger auth-as-error" role="alert"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div>${esc(asError)}</div></div>` : ""}
            ${password ? `<button type="button" class="auth-switch" data-auth-switch="mail">Войти через почту</button>` : ""}
          </div>` : ""}
          ${password ? `
          <div class="auth-view" data-auth-view="mail" ${firstView === "mail" ? "" : "hidden"}>
            <p class="auth__sub">${asLogin ? "Почта" : "Логин"} и пароль те же, что в ${site}. Регистрация проходит на сайте соцсети.</p>
            <form class="ed-form auth-form" id="avLoginForm" autocomplete="on" novalidate>
              <div class="ed-field">
                <label class="ed-field__label" for="avLoginInput">${asLogin ? "Электронная почта" : "Логин или электронная почта"}</label>
                <div class="ed-field__wrap"><input class="ed-input" type="${asLogin ? "email" : "text"}" name="login" id="avLoginInput" autocomplete="username" autocapitalize="off" spellcheck="false" required ${firstView === "mail" ? "autofocus" : ""} /></div>
              </div>
              <div class="ed-field">
                <label class="ed-field__label" for="avLoginPass">Пароль</label>
                <div class="ed-field__wrap">
                  <input class="ed-input ed-input--action" type="password" name="password" id="avLoginPass" autocomplete="current-password" required />
                  <button type="button" class="ed-field__action" id="avPassToggle" aria-controls="avLoginPass" aria-pressed="false">Показать</button>
                </div>
              </div>
              <div class="ed-note ed-note--danger auth-error" id="avLoginErr" role="alert" ${asError && !social ? "" : "hidden"}><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div id="avLoginErrText">${social ? "" : esc(asError)}</div></div>
              <button type="submit" class="ed-btn ed-btn--primary ed-btn--lg ed-btn--block auth-submit">Войти</button>
            </form>
            ${social ? `<button type="button" class="auth-switch" data-auth-switch="as">Войти через ${site}</button>` : ""}
          </div>` : ""}
          <p class="auth__switch">Нет аккаунта? <a class="auth-link" href="${esc(registerUrl())}" target="_blank" rel="noopener">Создать в ${site}</a></p>
        </div>
      </div>
    </div>`;
  if (asUser) _upgradeAvatars(ctx.outlet, _asUserAvatar(asUser));
  ctx.outlet.querySelectorAll("[data-auth-switch]").forEach(btn => btn.addEventListener("click", () => {
    const view = btn.dataset.authSwitch;
    ctx.outlet.querySelectorAll("[data-auth-view]").forEach(box => { box.hidden = box.dataset.authView !== view; });
    (view === "mail" ? document.querySelector("#avLoginInput") : document.querySelector(".auth-as"))?.focus();
  }));
  const pass = document.querySelector("#avLoginPass");
  document.querySelector("#avPassToggle")?.addEventListener("click", (e) => {
    const show = pass.type === "password";
    pass.type = show ? "text" : "password";
    e.currentTarget.textContent = show ? "Скрыть" : "Показать";
    e.currentTarget.setAttribute("aria-pressed", String(show));
  });
  document.querySelector("#avLoginForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = document.querySelector("#avLoginErr");
    const submit = e.target.querySelector(".auth-submit");
    err.hidden = true;
    const fd = new FormData(e.target);
    submit.classList.add("is-loading");
    try {
      await login(fd.get("login").toString().trim(), fd.get("password").toString());
      ctx.nav(next && next.startsWith("/") ? next : "/");
    } catch (exc) {
      err.hidden = false;
      document.querySelector("#avLoginErrText").textContent = _loginErrorMessage(exc);
    } finally {
      submit.classList.remove("is-loading");
    }
  });
}

export const LIST_LABELS = {
  watching:  { one: "Смотрю",        many: "Смотрю" },
  planned:   { one: "В планах",      many: "В планах" },
  completed: { one: "Просмотрено",   many: "Просмотрено" },
  dropped:   { one: "Брошено",       many: "Брошено" },
  postponed: { one: "Отложено",      many: "Отложено" },
  favorite:  { one: "Избранное",     many: "Избранное" },
};
const LIST_ICONS = {
  watching: "fa-eye", planned: "fa-bookmark", completed: "fa-circle-check",
  postponed: "fa-pause", dropped: "fa-ban", favorite: "fa-star",
};
const LIST_ORDER = ["watching", "planned", "completed", "postponed", "dropped", "favorite"];
// «Избранное» (favorite) живёт отдельно — /my/favorites. В /my/lists
// показываем только взаимоисключающие статусы.
const LIST_ORDER_MYLISTS = ["watching", "planned", "completed", "postponed", "dropped"];

/** Форма слова для числа n: forms — для 1, 2–4 и 5+ («тайтл», «тайтла», «тайтлов»); 11–19 — третья. */
function _plural(n, forms) {
  const a = Math.abs(n) % 100, b = a % 10;
  return forms[a > 10 && a < 20 ? 2 : b === 1 ? 0 : b >= 2 && b <= 4 ? 1 : 2];
}
const TITLE_FORMS = ["тайтл", "тайтла", "тайтлов"];

/** HTML шапки раздела (.page-head): заголовок title и подзаголовок sub экранируются, actions —
 *  готовая разметка кнопок; пустые sub и actions не выводятся. */
function _pageHead(title, sub = "", actions = "") {
  return `
    <div class="page-head">
      <div class="page-head__text">
        <h1 class="page-head__title">${esc(title)}</h1>
        ${sub ? `<p class="page-head__sub">${esc(sub)}</p>` : ""}
      </div>
      ${actions ? `<div class="page-head__actions">${actions}</div>` : ""}
    </div>`;
}

/** HTML сетки карточек избранного из записей items (/account/lists) через ctx.makeCard, постер —
 *  poster_url или cover; пусто — заглушка «В избранном пока пусто» со ссылкой на топ. Отдаётся
 *  строкой (outerHTML), поэтому обработчики карточек из makeCard не переносятся. */
function _listCards(items) {
  if (!items.length) return ctx.errorPage({
    title: "В избранном пока пусто",
    message: "Отмечайте тайтлы звёздочкой на их странице, и они появятся здесь.",
    action: { href: "/top", label: "Открыть топ" },
    icon: "far fa-star",
  });
  const g = document.createElement("div");
  g.className = "ed-grid av-grid";
  items.forEach(v => g.appendChild(ctx.makeCard({
    mal_id: v.mal_id, title: v.title || "", _ru: v.title || "",
    images: { jpg: { large_image_url: v.poster_url || v.cover } },
  })));
  return g.outerHTML;
}

/** Записи списков: GET /account/lists, со status — только этот статус (favorite — избранное);
 *  сбой — пустой массив. */
async function _listsFetch(status) {
  try {
    const params = status ? `?status=${encodeURIComponent(status)}` : "";
    return await _fetchJson(`/account/lists${params}`);
  } catch (_) { return []; }
}

/** Страница «Избранное» (/my/favorites): загрузка, затем карточки из /account/lists?status=favorite
 *  и их число; русские названия и обложки — ctx.enrichWithShiki. Гостю — окно входа «favorites»
 *  и переход на /login?next=/my/favorites. */
export async function viewMyFavorites() {
  ctx.setActive("my-favorites");
  if (!ctx.state.user) { openGate("favorites"); ctx.nav("/login?next=/my/favorites"); return; }
  ctx.outlet.innerHTML = `<div class="page-stack">${_pageHead("Избранное")}<div>${ctx.loadingBlock()}</div></div>`;
  const list = await _listsFetch("favorite");
  ctx.outlet.innerHTML = `
    <div class="page-stack">
      ${_pageHead("Избранное", list.length ? `${list.length} ${_plural(list.length, TITLE_FORMS)}` : "")}
      <section class="ed-panel"><div class="ed-panel__body" id="avFavGrid">${_listCards(list)}</div></section>
    </div>`;
  // После рендера добавим русские названия и добьём обложки из Shikimori.
  const grid = document.querySelector("#avFavGrid .av-grid");
  if (grid && ctx.enrichWithShiki) ctx.enrichWithShiki(grid, list);
}

/** Страница «Продолжить просмотр»: state.watch заново из GET /account/history (сбой — прежний);
 *  тайтлы, досмотренные до последней серии, скрыты, свежие — сверху. Крестик — store.removeWatch,
 *  «Очистить список» — confirmWithCountdown и store.clearAllHistory; гостю — окно входа и /login. */
export async function viewMyContinue() {
  ctx.setActive("my-continue");
  if (!ctx.state.user) { openGate("watching"); ctx.nav("/login?next=/my/continue"); return; }

  // Всегда тянем свежий /account/history перед рендером. Локальный state.watch
  // заполняется только при бутстрапе страницы, и если пользователь в той же
  // сессии посмотрел что-то и вернулся сюда SPA-переходом — локальные данные
  // устарели. Бэкенд отдаёт только реальные точки продолжения: 5+ минут
  // просмотра или завершённые короткие серии, поэтому повторно фильтровать
  // порог здесь не нужно.
  try {
    const fresh = await _fetchJson("/account/history");
    ctx.state.watch = Object.fromEntries(
      (fresh || []).map(h => [String(h.mal_id), {
        at: Date.parse(h.updated_at || "") || Date.now(),
        title: h.title || "",
        cover: h.poster_url || "",
        ep: h.last_episode || 1,
        time: h.episode_seconds || 0,
        duration: h.episode_duration || 0,
        total: h.episodes_total || 0,
      }])
    );
  } catch (_) { /* используем то что есть в state.watch, если сеть легла */ }

  const isEpFinished = (v) => v.duration > 0
    && (v.time >= v.duration * 0.92 || v.time >= v.duration - 90);
  const nextEp = (v) => isEpFinished(v) ? v.ep + 1 : v.ep;

  // Убираем тайтлы, все серии которых уже досмотрены (total>0 и nextEp за пределами).
  const entries = Object.entries(ctx.state.watch)
    .map(([id, v]) => ({ mal_id: Number(id), ...v }))
    .filter(v => !(v.total > 0 && nextEp(v) > v.total))
    .sort((a, b) => (b.at || 0) - (a.at || 0));
  if (!entries.length) {
    ctx.outlet.innerHTML = `<div class="page-stack">${_pageHead("Продолжить просмотр")}<section class="ed-panel">` + ctx.errorPage({
      title: "Пока нечего продолжать",
      message: "Посмотрите аниме хотя бы 5 минут или досмотрите короткую серию, и тайтл появится здесь с того же места.",
      action: { href: "/", label: "Выбрать аниме" },
      icon: "fas fa-clock-rotate-left",
    }) + `</section></div>`;
    return;
  }
  ctx.outlet.innerHTML = `
    <div class="page-stack">
      ${_pageHead("Продолжить просмотр", `${entries.length} ${_plural(entries.length, TITLE_FORMS)}`,
        `<button type="button" class="ed-btn ed-btn--ghost continue-clear" id="avContinueClear" aria-label="Очистить список" title="Очистить список"><i class="fas fa-trash-can" aria-hidden="true"></i><span>Очистить список</span></button>`)}
      <section class="ed-panel"><div class="ed-panel__body"><div class="ed-grid av-grid" id="g"></div></div></section>
    </div>`;
  const g = document.querySelector("#g");
  entries.forEach(v => {
    const displayEp = nextEp(v);
    const finished = isEpFinished(v);
    const wrap = document.createElement("div");
    wrap.className = "av-card-wrap";
    wrap.dataset.mal = String(v.mal_id);
    const src = v.cover ? ctx.imgUrl(v.cover) : "";
    // The poster already names the episode; the caption says what is left of it.
    const leftMin = v.duration > 0 ? Math.max(1, Math.round((v.duration - v.time) / 60)) : 0;
    const metaText = finished ? "Следующая серия" : leftMin ? `Осталось ${leftMin} мин` : "Продолжить просмотр";
    const pct = !finished && v.duration > 0 ? Math.min(100, Math.round(v.time / v.duration * 100)) : 0;
    wrap.innerHTML = `
      <a class="ed-tile av-card" href="/anime/${v.mal_id}/" data-mal="${v.mal_id}">
        <span class="ed-tile__media av-card-img">
          <i class="fas fa-film" aria-hidden="true"></i>
          <img src="${esc(src)}" alt="${esc(v.title || "")}"
               onerror="this.dataset.broken='1';this.removeAttribute('src');">
          <span class="tile-flag">${displayEp}-я серия</span>
          ${pct ? `<span class="tile-progress" aria-hidden="true"><i style="width:${pct}%"></i></span>` : ""}
        </span>
        <span class="ed-tile__title av-card-title" title="${esc(v.title || "")}">${esc(v.title || "")}</span>
        <span class="ed-tile__meta av-card-meta">${esc(metaText)}</span>
      </a>
      <button type="button" class="ed-iconbtn tile-action card-remove" title="Убрать из списка"
              data-mal="${v.mal_id}" aria-label="Убрать «${esc(v.title || "")}» из списка">
        <i class="fas fa-xmark" aria-hidden="true"></i>
      </button>`;
    g.appendChild(wrap);
  });
  if (ctx.enrichWithShiki) ctx.enrichWithShiki(g, entries);

  // Per-title remove
  g.addEventListener("click", async (e) => {
    const btn = e.target.closest(".card-remove");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const id = Number(btn.dataset.mal);
    btn.disabled = true;
    await store.removeWatch(id);
    const wrap = btn.closest(".av-card-wrap");
    if (wrap) wrap.remove();
    // если стало пусто — перерисуем страницу (empty-state)
    if (!Object.keys(ctx.state.watch).filter(k => (ctx.state.watch[k].time || 0) >= 300).length) {
      viewMyContinue();
    }
  });

  // Clear-all with countdown-confirm
  document.querySelector("#avContinueClear")?.addEventListener("click", () => {
    confirmWithCountdown({
      title: "Очистить список «Продолжить просмотр»?",
      body: "Прогресс просмотра удалится с сервера на всех устройствах. Вернуть его нельзя.",
      countdownSec: 5,
      yesLabel: "Очистить список",
      noLabel: "Отмена",
      onConfirm: async () => {
        const r = await store.clearAllHistory();
        viewMyContinue();
        return r;
      },
    });
  });
}

// ==== confirm dialog with countdown ====
/** Показывает модалку «Вы уверены?». Кнопка «Да» становится доступной только
 *  после обратного отсчёта (по ТЗ — 5 сек). Полезно для разрушительных
 *  операций: пользователь успевает одуматься, чтобы не кликнуть случайно. */
export function confirmWithCountdown({
  title = "Подтверждение",
  body  = "",
  countdownSec = 5,
  yesLabel = "Да",
  noLabel = "Отмена",
  onConfirm,
}) {
  let tick = 0;
  const dialog = _openDialog("confirm-overlay", `
    <h2 class="ed-dialog__title" id="avConfirmTitle">${esc(title)}</h2>
    <p class="ed-dialog__text">${esc(body)}</p>
    <div class="ed-dialog__actions">
      <button type="button" class="ed-btn ed-btn--ghost" id="avConfirmNo" data-dialog-close autofocus>${esc(noLabel)}</button>
      <button type="button" class="ed-btn ed-btn--danger confirm-yes" id="avConfirmYes" disabled>
        <span class="confirm-yes-label">${esc(yesLabel)}</span>
        <span class="confirm-countdown" id="avConfirmTimer">(${countdownSec})</span>
      </button>
    </div>`, { label: "avConfirmTitle", onClose: () => clearInterval(tick) });
  const wrap = dialog.el;

  let remaining = countdownSec;
  const timerEl = wrap.querySelector("#avConfirmTimer");
  const yesBtn = wrap.querySelector("#avConfirmYes");
  const labelEl = wrap.querySelector(".confirm-yes-label");

  tick = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(tick);
      timerEl.textContent = "";
      yesBtn.disabled = false;
      yesBtn.classList.add("ready");
      labelEl.textContent = yesLabel;
    } else {
      timerEl.textContent = `(${remaining})`;
    }
  }, 1000);

  yesBtn.addEventListener("click", async () => {
    if (yesBtn.disabled) return;
    yesBtn.classList.add("is-loading");
    try { if (onConfirm) await onConfirm(); } finally { dialog.close(); }
  });
}

// Старые имена на случай прямого вызова из app.js legacy-путей.
export const viewMyWatching = viewMyContinue;
export const viewMyHistory  = viewMyContinue;

/** Основной раздел «Списки» — вкладки по статусам, плюс отдельный таб «Любимые». */
export async function viewMyLists(activeStatus) {
  ctx.setActive("my-lists");
  if (!ctx.state.user) { openGate("lists"); ctx.nav("/login?next=/my/lists"); return; }
  const allowed = new Set(LIST_ORDER_MYLISTS);
  const status = allowed.has(activeStatus) ? activeStatus : "watching";
  ctx.outlet.innerHTML = `<div class="page-stack">${_pageHead("Списки")}${ctx.loadingBlock()}</div>`;
  let counts = { watching: 0, planned: 0, completed: 0, dropped: 0, postponed: 0, favorite: 0 };
  try { counts = await _fetchJson("/account/lists/counts"); } catch (_) {}
  const items = await _listsFetch(status);

  const tabs = LIST_ORDER_MYLISTS.map(s => {
    const label = LIST_LABELS[s].one;
    const c = counts[s] || 0;
    const active = s === status;
    return `<a class="ed-tabs__item${active ? " is-active" : ""}" href="/my/lists/${s}" data-status="${s}"${active ? ' aria-current="page"' : ""}>
      ${esc(label)}${c ? `<span class="ed-tabs__count">${c}</span>` : ""}
    </a>`;
  }).join("");

  const cardsHtml = items.length
    ? `<div class="ed-grid av-grid">${items.map(v => _listCardWithActions(v, status)).join("")}</div>`
    : _listEmptyState(status);

  ctx.outlet.innerHTML = `
    <div class="page-stack">
      ${_pageHead("Списки")}
      <section class="ed-panel list-panel">
        <div class="ed-panel__body">
          <nav class="ed-tabs tabs-wrap" id="avListTabs" aria-label="Статус в списке">${tabs}</nav>
          <div id="avListGrid">${cardsHtml}</div>
        </div>
      </section>
    </div>`;
  const grid = document.querySelector("#avListGrid .av-grid");
  if (grid) {
    if (ctx.enrichWithShiki) ctx.enrichWithShiki(grid, items);
    _bindListCardActions(grid, status);
  }
  _liveLists = { root: document.querySelector("#avListGrid"), apply: (changes) => _applyListChanges(status, changes) };
}

/** Запись сменила список, пока открыта вкладка current: карточка уходит из неё или приходит в неё, счётчики — с
 *  сервера */
async function _applyListChanges(current, changes) {
  const box = document.querySelector("#avListGrid");
  if (!box) return;
  for (const { mal_id: mal, entry } of changes) {
    if (!mal) continue;
    const card = box.querySelector(`.av-card-wrap[data-mal="${mal}"]`);
    const belongs = entry?.status === current;
    if (card && !belongs) {
      card.classList.add("slide-out");
      setTimeout(() => {
        card.remove();
        if (!box.querySelector(".av-card-wrap")) box.innerHTML = _listEmptyState(current);
      }, 180);
    } else if (!card && belongs) {
      let grid = box.querySelector(".av-grid");
      if (!grid) {
        box.innerHTML = `<div class="ed-grid av-grid"></div>`;
        grid = box.querySelector(".av-grid");
        _bindListCardActions(grid, current);
      }
      const item = { mal_id: mal, title: entry.title, poster_url: entry.cover, status_source: entry.status_source };
      grid.insertAdjacentHTML("afterbegin", _listCardWithActions(item, current));
      if (ctx.enrichWithShiki) ctx.enrichWithShiki(grid.firstElementChild, [item]);
    }
  }
  const counts = await _freshListCounts();
  if (counts) _paintTabCounts(document.querySelector("#avListTabs"), counts);
}

/** HTML пустой вкладки status в «Списках» (ctx.errorPage): «В списке «…» пока пусто», подсказка про
 *  меню «В список» и ссылка на топ. */
function _listEmptyState(status) {
  return ctx.errorPage({
    title: `В списке «${LIST_LABELS[status].one}» пока пусто`,
    message: "Откройте страницу аниме и выберите статус в меню «В список».",
    action: { href: "/top", label: "Открыть топ" },
    icon: "fas fa-list",
  });
}

/** Сдвинуть на delta счётчик вкладки status в «Списках» (#avListTabs) без запроса к серверу:
 *  не ниже 0; ноль — бейдж .ed-tabs__count убирается, нет бейджа — создаётся; нет вкладки — ничего. */
function _bumpListCount(status, delta) {
  const tab = document.querySelector(`#avListTabs [data-status="${status}"]`);
  if (!tab) return;
  let badge = tab.querySelector(".ed-tabs__count");
  const next = Math.max(0, Number(badge?.textContent || 0) + delta);
  if (!next) { badge?.remove(); return; }
  if (!badge) {
    badge = document.createElement("span");
    badge.className = "ed-tabs__count";
    tab.appendChild(badge);
  }
  badge.textContent = String(next);
}

/** Карточка со всплывающим меню «переместить/удалить». Рендерится как строка
 *  HTML, обработчики вешаются через делегирование в _bindListCardActions. */
function _listCardWithActions(v, currentStatus) {
  const mal = Number(v.mal_id);
  const src = v.poster_url ? ctx.imgUrl(v.poster_url) : "";
  const title = v.title || `#${mal}`;
  const autoBadge = v.status_source === "auto"
    ? `<span class="tile-flag" title="Статус выставлен автоматически">Автостатус</span>`
    : "";
  // Опции перемещения = все статусы КРОМЕ текущего. Плюс «Убрать из списков».
  const moveOptions = LIST_ORDER_MYLISTS.filter(s => s !== currentStatus).map(s =>
    `<button type="button" class="ed-menu__item lp-option" role="menuitem" data-action="move" data-status="${s}"><i class="fas ${LIST_ICONS[s]}" aria-hidden="true"></i>${esc(LIST_LABELS[s].one)}</button>`
  ).join("");
  return `
    <div class="av-card-wrap" data-mal="${mal}">
      <a class="ed-tile av-card" href="/anime/${mal}/" data-mal="${mal}">
        <span class="ed-tile__media av-card-img">
          <i class="fas fa-film" aria-hidden="true"></i>
          <img src="${esc(src)}" alt="${esc(title)}"
               onerror="this.dataset.broken='1';this.removeAttribute('src');">
          ${autoBadge}
        </span>
        <span class="ed-tile__title av-card-title" title="${esc(title)}">${esc(title)}</span>
        <span class="ed-tile__meta av-card-meta">${esc(LIST_LABELS[currentStatus]?.one || "")}</span>
      </a>
      <button type="button" class="ed-iconbtn tile-action card-action-menu" title="Действия"
              data-mal="${mal}" aria-haspopup="menu" aria-expanded="false" aria-label="Действия с «${esc(title)}»">
        <i class="fas fa-ellipsis" aria-hidden="true"></i>
      </button>
      <div class="ed-menu card-action-pop" role="menu" hidden>
        <div class="card-action-title">Перенести в список</div>
        ${moveOptions}
        <div class="ed-menu__divider" role="separator"></div>
        <button type="button" class="ed-menu__item is-danger lp-option lp-danger" role="menuitem" data-action="remove"><i class="fas fa-xmark" aria-hidden="true"></i>Убрать из списков</button>
      </div>
    </div>`;
}

/** Меню у узкой карточки может вылезти за экран — вернуть его внутрь, как FitMenu() в AnimeSocial */
function _fitMenu(pop) {
  pop.style.left = pop.style.right = "";
  const gap = 8;
  const r = pop.getBoundingClientRect();
  // Read the offset before touching the styles: right: auto alone sends the menu to its static position.
  const left = pop.offsetLeft;
  if (r.left < gap) {
    pop.style.right = "auto";
    pop.style.left = `${left + gap - r.left}px`;
  } else if (r.right > window.innerWidth - gap) {
    pop.style.right = "auto";
    pop.style.left = `${left - (r.right - window.innerWidth + gap)}px`;
  }
}

/** Карточкам списка в grid — класс is-menu-open и aria-expanded у «⋯» по тому, открыто ли их меню */
function _syncCardMenus(grid) {
  grid.querySelectorAll(".av-card-wrap").forEach(wrap => {
    const pop = wrap.querySelector(".card-action-pop");
    wrap.classList.toggle("is-menu-open", !!pop && !pop.hidden);
    wrap.querySelector(".card-action-menu")?.setAttribute("aria-expanded", String(!!pop && !pop.hidden));
  });
}

/** Обработчики карточек «Списков» в grid (вкладка currentStatus): «⋯» открывает меню (_fitMenu, фокус),
 *  пункт переносит тайтл в другой список или убирает (store.setListStatus) — карточка уезжает, счётчики
 *  вкладок и пустое состояние обновляются; клик мимо (window._avListCardCloser) и Escape закрывают меню */
function _bindListCardActions(grid, currentStatus) {
  grid.addEventListener("click", async (e) => {
    const menuBtn = e.target.closest(".card-action-menu");
    if (menuBtn) {
      e.preventDefault();
      e.stopPropagation();
      const wrap = menuBtn.closest(".av-card-wrap");
      const pop = wrap.querySelector(".card-action-pop");
      const opening = pop.hidden;
      // Закроем все другие открытые меню
      grid.querySelectorAll(".card-action-pop").forEach(p => { if (p !== pop) p.hidden = true; });
      pop.hidden = !opening;
      _syncCardMenus(grid);
      if (opening) {
        _fitMenu(pop);
        pop.querySelector(".ed-menu__item")?.focus({ preventScroll: true });
      }
      return;
    }
    const opt = e.target.closest(".card-action-pop .lp-option");
    if (!opt) return;
    e.preventDefault();
    e.stopPropagation();
    const wrap = opt.closest(".av-card-wrap");
    const pop = wrap.querySelector(".card-action-pop");
    const mal = Number(wrap.dataset.mal);
    const action = opt.dataset.action;
    pop.hidden = true;
    _syncCardMenus(grid);
    const newStatus = action === "move" ? opt.dataset.status : null;
    const entry = ctx.state.lists?.[String(mal)] || {};
    const res = await store.setListStatus(mal, newStatus, action === "move" ? { title: entry.title, cover: entry.cover } : {});
    if (!res) return;
    // Тайтл больше не в текущем списке: карточка уходит, счётчики вкладок меняются, пустой список получает пустое состояние.
    wrap.classList.add("slide-out");
    setTimeout(() => {
      wrap.remove();
      _bumpListCount(currentStatus, -1);
      if (newStatus) _bumpListCount(newStatus, 1);
      const box = document.querySelector("#avListGrid");
      if (box && !box.querySelector(".av-card-wrap")) box.innerHTML = _listEmptyState(currentStatus);
    }, 180);
  });
  // Клик мимо — закрыть открытые меню. Рендер списков может повторяться, поэтому
  // держим ровно один document-listener и снимаем предыдущий перед новым.
  if (window._avListCardCloser) {
    document.removeEventListener("click", window._avListCardCloser);
  }
  window._avListCardCloser = (e) => {
    if (!document.contains(grid)) {
      document.removeEventListener("click", window._avListCardCloser);
      window._avListCardCloser = null;
      return;
    }
    if (e.target.closest(".card-action-menu")) return;
    if (e.target.closest(".card-action-pop")) return;
    grid.querySelectorAll(".card-action-pop").forEach(p => p.hidden = true);
    _syncCardMenus(grid);
  };
  document.addEventListener("click", window._avListCardCloser);
  // Escape closes an open card menu and returns focus to its «⋯» button.
  grid.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const open = grid.querySelector(".card-action-pop:not([hidden])");
    if (!open) return;
    open.hidden = true;
    _syncCardMenus(grid);
    open.closest(".av-card-wrap")?.querySelector(".card-action-menu")?.focus();
  });
}

/** «Настройки → Аккаунт»: имя, профиль и почта */
function _accountKv(s) {
  return `<dt>Имя</dt><dd>${esc(s.name || s.email || "")}</dd>
              ${s.handle ? `<dt>Профиль</dt><dd><a href="${esc(s.profile_path || "/@" + s.handle)}">@${esc(s.handle)}</a></dd>` : ""}
              ${s.email ? `<dt>Электронная почта</dt><dd>${esc(s.email)}</dd>` : ""}`;
}

/** Страница «Настройки»: «Общие» (аккаунт, автосписки, любимая озвучка, тема) или при tab «privacy»
 *  «Конфиденциальность»; гость — окно входа и /login?next=/my/settings. Переключатели сохраняют
 *  store.setAutoAddLists и store.setPrivacy, тема — applyTheme; вкладки темы следят за av:theme */
export async function viewMySettings(tab) {
  ctx.setActive("my-settings");
  if (!ctx.state.user) { openGate("settings"); ctx.nav("/login?next=/my/settings"); return; }
  const s = ctx.state.user;
  const privacy = { ...PRIVACY_DEFAULTS, ...(ctx.state.privacy || {}) };
  const autoLists = ctx.state.autoAddLists !== false;
  const activeTab = tab === "privacy" ? "privacy" : "general";
  // «Любимая озвучка» — свой модуль, его грузит только эта вкладка. Не загрузился (сайт обновился, а вкладка открыта
  // до выпуска) — страница без этой строки и просьба перезагрузить; сами не перезагружаем: человек может смотреть серию
  const favDub = activeTab === "general"
    ? await import("./account/fav-dub-settings.js").catch(() => { siteState.askReload(); return null; }) : null;
  if (!location.pathname.startsWith("/my/settings")) return;  // пока грузился модуль, ушли на другую страницу
  const tabLink = (key, href, label) => `<a class="ed-tabs__item${activeTab === key ? " is-active" : ""}" href="${href}"${activeTab === key ? ' aria-current="page"' : ""}>${label}</a>`;
  const theme = getTheme();
  const themeOption = (value) => `<button type="button" class="ed-tabs__item${theme === value ? " is-active" : ""}" role="radio" aria-checked="${theme === value}" data-theme-value="${value}">${esc(themeLabel(value))}</button>`;

  ctx.outlet.innerHTML = `
    <div class="page-stack settings-page">
      ${_pageHead("Настройки")}
      <nav class="ed-tabs ed-tabs--line" aria-label="Разделы настроек">
        ${tabLink("general", "/my/settings", "Общие")}${tabLink("privacy", "/my/settings/privacy", "Конфиденциальность")}
      </nav>
      ${activeTab === "general" ? `
        <section class="ed-panel" aria-labelledby="avSetAccount">
          <div class="ed-panel__head"><span id="avSetAccount">Аккаунт</span></div>
          <div class="ed-panel__body settings-body">
            <dl class="ed-kv" id="avSetAccountKv">
              ${_accountKv(s)}
            </dl>
            <div class="ed-note"><i class="fas fa-circle-info" aria-hidden="true"></i><div>Имя и пароль меняются в <a href="${esc(socialSiteUrl())}" target="_blank" rel="noopener">кабинете ${esc(socialSiteName())}</a>.</div></div>
          </div>
        </section>
        <section class="ed-panel" aria-labelledby="avSetWatch">
          <div class="ed-panel__head"><span id="avSetWatch">Просмотр</span></div>
          <div class="ed-panel__body settings-body">
            <div class="settings-option">
              <label class="ed-switch"><span>Добавлять в «Смотрю» и «Просмотрено» автоматически</span><input type="checkbox" role="switch" id="avAutoAddToggle" ${autoLists ? "checked" : ""} /></label>
              <p class="settings-help">Вместе с этим отключается правило «30 дней без просмотра, тайтл переходит в „Брошено“». Автопереключение серий включается под плеером.</p>
            </div>
            ${favDub ? favDub.favDubRow() : ""}
          </div>
        </section>
        <section class="ed-panel" aria-labelledby="avSetLook">
          <div class="ed-panel__head"><span id="avSetLook">Оформление</span></div>
          <div class="ed-panel__body settings-body">
            <div class="ed-field">
              <span class="ed-field__label" id="avThemeLabel">Тема</span>
              <div class="tabs-scroll"><div class="ed-tabs theme-tabs" role="radiogroup" aria-labelledby="avThemeLabel">
                ${themeOption("system")}${themeOption("light")}${themeOption("dark")}
              </div></div>
              <div class="ed-field__note">Выбор хранится в этом браузере.</div>
            </div>
          </div>
        </section>
      ` : `
        <section class="ed-panel" aria-labelledby="avSetPrivacy">
          <div class="ed-panel__head"><span id="avSetPrivacy">Публичный профиль</span></div>
          <div class="ed-panel__body settings-body">
            <div class="settings-option">
              <label class="ed-switch"><span>Скрыть мои списки</span><input type="checkbox" role="switch" id="avHideListsToggle" ${privacy.hide_lists ? "checked" : ""} /></label>
              <p class="settings-help">Другие пользователи увидят надпись «Списки скрыты настройками приватности». Вы сами видите списки как обычно.</p>
            </div>
            <div class="settings-option">
              <label class="ed-switch"><span>Скрыть активность</span><input type="checkbox" role="switch" id="avHideActivityToggle" ${privacy.hide_activity ? "checked" : ""} /></label>
              <p class="settings-help">Скрытая активность не передаётся посторонним ни на странице, ни через API.</p>
            </div>
          </div>
        </section>
        ${authConfig.as_login ? `
        <section class="ed-panel" aria-labelledby="avSetPresence">
          <div class="ed-panel__head"><span id="avSetPresence">Присутствие</span></div>
          <div class="ed-panel__body settings-body">
            <div class="settings-option">
              <label class="ed-switch"><span>Показывать, что я на AsoPlay</span><input type="checkbox" role="switch" id="avShowPresenceToggle" ${privacy.hide_presence ? "" : "checked"} /></label>
              <p class="settings-help">Друзья увидят «онлайн на AsoPlay» здесь и в ${esc(socialSiteName())}. В ${esc(socialSiteName())} отметка видна, если вы вошли в AsoPlay через ${esc(socialSiteName())}.</p>
            </div>
            <div class="settings-option">
              <label class="ed-switch"><span>Показывать, что я смотрю</span><input type="checkbox" role="switch" id="avShowWatchingToggle" ${privacy.show_watching && !privacy.hide_presence ? "checked" : ""}${privacy.hide_presence ? " disabled" : ""} /></label>
              <p class="settings-help">Рядом с отметкой появится тайтл, который сейчас играет у вас в плеере, со ссылкой на него.</p>
            </div>
          </div>
        </section>` : ""}
      `}
    </div>`;

  if (activeTab === "general") {
    document.querySelector("#avAutoAddToggle")?.addEventListener("change", e => store.setAutoAddLists(e.target.checked));
    favDub?.bindFavDub(ctx.outlet.querySelector(".fav-dub"), {
      get: () => store.getFavoriteDub(),
      set: name => store.setFavoriteDub(name),
      chosen: () => Object.values(ctx.state.dubPrefs || {}).filter(key => key && !String(key).startsWith("sub:")),
      fetchJson: _fetchJson,
      openDialog: _openDialog,
    });
    const themeTabs = document.querySelector(".theme-tabs");
    // The header and the sheet can change the theme while this page is open.
    const paintTheme = () => {
      if (!themeTabs?.isConnected) { document.removeEventListener("av:theme", paintTheme); return; }
      themeTabs.querySelectorAll("[data-theme-value]").forEach(b => {
        const on = b.dataset.themeValue === getTheme();
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-checked", String(on));
      });
    };
    themeTabs?.addEventListener("click", (e) => {
      const b = e.target.closest("[data-theme-value]");
      if (b) applyTheme(b.dataset.themeValue);
    });
    document.addEventListener("av:theme", paintTheme);
  } else {
    document.querySelector("#avHideListsToggle")?.addEventListener("change", e => store.setPrivacy({ hide_lists: e.target.checked }));
    document.querySelector("#avHideActivityToggle")?.addEventListener("change", e => store.setPrivacy({ hide_activity: e.target.checked }));
    // Без отметки «на AsoPlay» показывать, что смотрю, не к чему: переключатель выключен и недоступен,
    // а сохранённый выбор вернётся вместе с отметкой
    const watching = document.querySelector("#avShowWatchingToggle");
    document.querySelector("#avShowPresenceToggle")?.addEventListener("change", e => {
      store.setPrivacy({ hide_presence: !e.target.checked });
      if (!watching) return;
      watching.disabled = !e.target.checked;
      watching.checked = e.target.checked && !!ctx.state.privacy?.show_watching;
    });
    watching?.addEventListener("change", e => store.setPrivacy({ show_watching: e.target.checked }));
  }
}

// ==== друзья ====
// Как страница «Друзья» в Anime Social (design/EDDAS/friends): вкладки и поиск в карточке, у друга — «Написать»
// и меню «⋯», сбоку — что друзья смотрят сейчас. Список и присутствие в соцсети приходят из Anime Social по её
// сессии (server/presence.py), кто на AsoPlay и что смотрит — с этого сервера. Дальше строки меняются по событиям
// живого соединения (av:presence, js/shared/realtime.js); статусы в соцсети обновляются, когда вкладка снова на экране.
const FRIENDS_STALE = 60_000;
const TITLE_FRIENDS_MAX = 30;
const TITLE_FRIEND_STATUS = {
  watching: "Смотрит", completed: "Просмотрено", planned: "В планах", postponed: "Отложено", dropped: "Брошено",
};
const TITLE_STATUS_ORDER = { watching: 0, completed: 1, postponed: 2, planned: 3, dropped: 4 };
const AGO_UNITS = [
  [31_570_560, ["год", "года", "лет"]],
  [2_630_880, ["месяц", "месяца", "месяцев"]],
  [604_800, ["неделю", "недели", "недель"]],
  [86_400, ["день", "дня", "дней"]],
  [3_600, ["час", "часа", "часов"]],
  [60, ["минуту", "минуты", "минут"]],
];
// Почему соцсеть не пропустила сообщение (server/presence.py, send_message)
const WRITE_REFUSALS = {
  privacy: "Этот человек ограничил, кто может ему писать.",
  friends: "Этот человек принимает сообщения только от друзей.",
  blacklist: "Вы не можете написать этому человеку.",
  blacklisted: "Вы не можете написать этому человеку.",
  blocked: "Страница этого человека заблокирована.",
  banned: "Страница этого человека заблокирована.",
  peer_banned: "Страница этого человека заблокирована.",
  peer_deleted: "Профиль удалён — написать нельзя.",
  not_found: "Такой страницы больше нет.",
};

/** Как «был в сети 5 минут назад» на сайте соцсети */
function _ago(unixSeconds) {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSeconds);
  for (const [len, forms] of AGO_UNITS) {
    if (diff >= len) { const n = Math.floor(diff / len); return `${n} ${_plural(n, forms)} назад`; }
  }
  return "только что";
}

const _friendOnline = f => !!(f.on_asoplay || f.social);

/** Где человек в сети — как presence_kind у Anime Social: on — в соцсети (сайт или приложение), client — только на
 *  AsoPlay, both — и там и там, off — нигде */
function _presenceKind(f) {
  return f.on_asoplay ? (f.social ? "both" : "client") : (f.social ? "on" : "off");
}

// Точка «в сети» цветами Anime Social: зелёная, фиолетовая или из двух половин — с её же подсказками
const PRESENCE_DOTS = {
  on: ["", "в сети"],
  client: [" is-client", "онлайн на AsoPlay"],
  both: [" is-both", "в сети и на AsoPlay"],
};

/** Точка «в сети» (.ed-ava__dot) по _presenceKind(f) с классом и подсказкой из PRESENCE_DOTS;
 *  нигде не в сети — пустая строка */
function _presenceDot(f) {
  const dot = PRESENCE_DOTS[_presenceKind(f)];
  return dot ? `<span class="ed-ava__dot${dot[0]}" title="${dot[1]}"></span>` : "";
}

/** Как на сервере (presence._rank): смотрят, на AsoPlay, в сети в соцсети, остальные — кто был позже */
function _friendOrder(a, b) {
  const rank = f => (f.watching ? 0 : f.on_asoplay ? 1 : f.social ? 2 : 3);
  return rank(a) - rank(b)
    || (rank(a) === 3 ? (b.last_seen || 0) - (a.last_seen || 0) : 0)
    || a.name.localeCompare(b.name, "ru");
}

/** Друг зашёл в соцсеть или вышел оттуда (событие соцсети через соединение сервер–сервер) */
function _applySocialPresence(items, ev) {
  const f = items.find(x => x.id === ev?.user_id);
  if (!f || f.deleted) return false;
  f.social = ev.online_where === "site" || ev.online_where === "mobile" ? ev.online_where : null;
  if (Number.isInteger(ev.last_seen)) f.last_seen = ev.last_seen;
  items.sort(_friendOrder);
  return true;
}

/** Событие о друге → его строка. Ушёл с AsoPlay — «был в сети только что» */
function _applyFriendPresence(items, ev) {
  const f = items.find(x => x.id === ev?.user?.id);
  if (!f || f.deleted) return false;
  const was = f.on_asoplay;
  f.on_asoplay = !!ev.on_asoplay;
  f.watching = f.on_asoplay ? (ev.watching || null) : null;
  if (was && !f.on_asoplay) f.last_seen = Math.floor(Date.now() / 1000);
  items.sort(_friendOrder);
  return true;
}

/** Буква лежит под фото: фото не загрузилось — видна буква */
function _avaInner(f) {
  const letter = Array.from((f.name || "А").trim())[0]?.toUpperCase() || "А";
  const img = f.avatar ? `<img src="${esc(f.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : "";
  return `<span class="ed-ava__initials">${esc(letter)}</span>${img}`;
}

/** Аватар друга в блоке «Друзья» тайтла: буква под фото (_avaInner) и точка присутствия (_presenceDot) */
function _friendAva(f) {
  return `<span class="ed-ava friend-ava">${_avaInner(f)}${_presenceDot(f)}</span>`;
}

/** Подпись под именем — словами Anime Social (user_presence_html): «в сети», «онлайн на AsoPlay», «смотрит «…» на
 *  AsoPlay», «в сети и на AsoPlay», «в сети, смотрит «…» на AsoPlay». Строка только про AsoPlay — фиолетовая
 *  (is-client), у «и там и там» фиолетовая лишь часть про AsoPlay (.presence-also). У тех, кто не в сети, соцсеть
 *  пишет город, а его в кратких данных пользователя нет — пишем, когда человек был в сети */
function _friendMeta(f) {
  const watch = f.watching
    ? `смотрит <a class="presence-client" href="${esc(f.watching.path)}">«${esc(f.watching.title)}»</a> на AsoPlay` : "";
  const kind = _presenceKind(f);
  if (kind === "both") return `в сети<span class="presence-also">${watch ? `, ${watch}` : " и на AsoPlay"}</span>`;
  if (kind === "client") return watch || "онлайн на AsoPlay";
  if (kind === "on") return f.social === "mobile" ? "в сети с телефона" : "в сети";
  if (f.last_seen) return esc(`${f.sex === 1 ? "был" : "была"} в сети ${_ago(f.last_seen)}`);
  return "не в сети";
}

// Сам удалил аккаунт — как у соцсети (friends/item.tpl): пометка вместо «в сети», без точки и «Написать»
const DELETED_MARK = `<span class="deleted-mark"><i class="fas fa-user-slash" aria-hidden="true"></i>Профиль удалён</span>`;

/** Строка друга: аватар с точкой, имя со значками, подпись _friendMeta, «Написать» и меню «⋯» (профиль
 *  на AsoPlay, страница в соцсети, «Удалить из друзей»). Удалившему аккаунт — пометка «Профиль удалён»,
 *  без точки и «Написать» */
function _friendItem(f) {
  const site = socialSiteName();
  const verify = f.verified ? `<i class="fas fa-circle-check ed-user__verify" title="Подтверждённая страница" aria-label="Подтверждённая страница"></i>` : "";
  const elite = f.elite ? `<i class="fas fa-gem ed-user__elite" title="Элита" aria-label="Элита"></i>` : "";
  return `
    <div class="ed-user friends__item" data-user-id="${f.id}">
      <a class="ed-ava ed-ava--lg friends__ava" href="${esc(f.profile_path)}" tabindex="-1" aria-hidden="true">${_avaInner(f)}${f.deleted ? "" : _presenceDot(f)}</a>
      <div class="ed-user__info">
        <a class="ed-user__name" href="${esc(f.profile_path)}"><span class="ed-user__text">${esc(f.name)}</span>${verify}${elite}</a>
        <div class="ed-user__meta${!f.deleted && _presenceKind(f) === "client" ? " is-client" : ""}">${f.deleted ? DELETED_MARK : _friendMeta(f)}</div>
      </div>
      <div class="friends__actions">
        ${f.deleted ? "" : `<button type="button" class="ed-btn ed-btn--secondary ed-btn--sm" data-friend-write="${f.id}" aria-label="Написать ${esc(f.name)}"><i class="fas fa-comment" aria-hidden="true"></i><span class="friends__label">Написать</span></button>`}
        <div class="friends__menu-wrap">
          <button type="button" class="ed-iconbtn" data-friend-menu aria-label="Действия" aria-haspopup="menu" aria-expanded="false"><i class="fas fa-ellipsis-h" aria-hidden="true"></i></button>
          <div class="ed-menu friends__menu" role="menu" hidden>
            <a class="ed-menu__item" role="menuitem" href="${esc(f.profile_path)}"><i class="fas fa-user" aria-hidden="true"></i>Профиль на AsoPlay</a>
            <a class="ed-menu__item" role="menuitem" href="${esc(f.social_url)}" target="_blank" rel="noopener"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>Страница в ${esc(site)}</a>
            <div class="ed-menu__divider" role="separator"></div>
            <button type="button" class="ed-menu__item is-danger" role="menuitem" data-friend-remove="${f.id}"><i class="fas fa-user-minus" aria-hidden="true"></i>Удалить из друзей</button>
          </div>
        </div>
      </div>
    </div>`;
}

/** «Смотрят сейчас» сбоку: тайтлы, которые друзья смотрят прямо сейчас, с постером и тем, кто смотрит */
function _friendsWatchPanel(items) {
  const byTitle = new Map();
  for (const f of items) {
    if (!f.watching) continue;
    if (!byTitle.has(f.watching.mal_id)) byTitle.set(f.watching.mal_id, { ...f.watching, who: [] });
    byTitle.get(f.watching.mal_id).who.push(f.name.split(/\s+/)[0]);
  }
  const titles = [...byTitle.values()].sort((a, b) => b.who.length - a.who.length || a.title.localeCompare(b.title, "ru"));
  const who = (names) => names.length <= 2 ? names.join(" и ") : `${names.slice(0, 2).join(", ")} и ещё ${names.length - 2}`;
  return `
    <section class="ed-panel friends-watch" aria-labelledby="avFriendsWatchHead">
      <div class="ed-panel__head"><span id="avFriendsWatchHead">Смотрят сейчас</span>${titles.length ? `<span class="friends__count">${titles.length}</span>` : ""}</div>
      <div class="ed-panel__body">
        ${titles.length ? `<ul class="friends-watch__list">${titles.map(t => `
          <li><a class="friends-watch__item" href="${esc(t.path)}">
            <span class="friends-watch__poster">${t.poster ? `<img src="${esc(ctx.imgUrl(t.poster))}" alt="" loading="lazy" onerror="this.remove()" />` : ""}<i class="fas fa-film" aria-hidden="true"></i></span>
            <span class="friends-watch__text"><span class="friends-watch__title">${esc(t.title)}</span><span class="friends-watch__who">${esc(who(t.who))}</span></span>
          </a></li>`).join("")}</ul>`
        : `<p class="friends-watch__empty">Сейчас никто из друзей не смотрит. Как только кто-то включит серию, тайтл появится здесь.</p>`}
      </div>
    </section>`;
}

/** «Написать» — окно сообщения, как на сайте соцсети; сообщение уходит в переписку Anime Social */
function _openWriteDialog(f) {
  const site = socialSiteName();
  const dialog = _openDialog("write-dialog", `
    <button type="button" class="ed-iconbtn av-dialog__close" aria-label="Закрыть" title="Закрыть" data-dialog-close><i class="fas fa-xmark" aria-hidden="true"></i></button>
    <h2 class="ed-dialog__title" id="avWriteTitle">Новое сообщение</h2>
    <div class="ed-user write-dialog__to">
      <span class="ed-ava">${_avaInner(f)}</span>
      <div class="ed-user__info"><div class="ed-user__name"><span class="ed-user__text">${esc(f.name)}</span></div><div class="ed-user__meta">Сообщение придёт в переписку ${esc(site)}</div></div>
    </div>
    <form class="write-dialog__form" novalidate>
      <textarea class="ed-textarea write-dialog__text" maxlength="4000" rows="4" placeholder="Напишите сообщение…" aria-label="Текст сообщения" autofocus></textarea>
      <div class="ed-note ed-note--danger write-dialog__error" role="alert" hidden><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div></div></div>
      <div class="ed-dialog__actions">
        <button type="button" class="ed-btn ed-btn--secondary" data-dialog-close>Отмена</button>
        <button type="submit" class="ed-btn ed-btn--primary" disabled>Отправить</button>
      </div>
    </form>`, { label: "avWriteTitle" });
  const form = dialog.el.querySelector(".write-dialog__form");
  const text = form.querySelector("textarea");
  const send = form.querySelector('[type="submit"]');
  const error = form.querySelector(".write-dialog__error");
  text.addEventListener("input", () => { send.disabled = !text.value.trim(); });
  // Ctrl+Enter — отправить, как в переписке соцсети
  text.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) form.requestSubmit(); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!text.value.trim() || send.disabled) return;
    send.disabled = true;
    error.hidden = true;
    try {
      const r = await _fetchJson(`/account/messages/${f.id}`, { method: "POST", body: { text: text.value } });
      form.outerHTML = `
        <div class="ed-note write-dialog__sent" role="status"><i class="fas fa-circle-check" aria-hidden="true"></i><div>Сообщение отправлено.</div></div>
        <div class="ed-dialog__actions">
          <a class="ed-btn ed-btn--secondary" href="${esc(r.dialog_url)}" target="_blank" rel="noopener">Открыть переписку</a>
          <button type="button" class="ed-btn ed-btn--primary" data-dialog-close autofocus>Готово</button>
        </div>`;
      dialog.el.querySelector("[data-dialog-close][autofocus]")?.focus();
    } catch (exc) {
      let reason = `Не удалось отправить. ${site} не отвечает — попробуйте чуть позже.`;
      if (exc.status === 403) reason = WRITE_REFUSALS[(exc.message.match(/"detail":"([a-z_]+)"/) || [])[1]] || "Этому человеку сейчас нельзя написать.";
      else if (exc.status === 429) reason = "Слишком много сообщений подряд. Подождите немного и отправьте снова.";
      else if (exc.status === 409) reason = `Связь с ${site} потеряна: войдите через ${site} ещё раз.`;
      error.querySelector("div").textContent = reason;
      error.hidden = false;
      send.disabled = false;
    }
  });
}

// Отказы соцсети в действиях с дружбой (server/presence.py, _social_call; detail — код соцсети)
const FRIEND_REFUSALS = {
  blacklisted: "Нельзя: кто-то из вас в чёрном списке у другого.",
  already_friends: "Вы уже друзья.",
  already_sent: "Заявка уже отправлена.",
  incoming_request: "Этот человек уже прислал вам заявку — примите её во вкладке «Заявки».",
  not_found: "Заявка уже неактуальна.",
};
const MUTUAL_FORMS = ["общий друг", "общих друга", "общих друзей"];

/** Текст ошибки действия с дружбой: 429 — не больше 50 заявок в сутки, 409 «not linked» — связь с
 *  соцсетью потеряна, иначе отказ из FRIEND_REFUSALS по коду detail или «… не ответил» */
function _friendActionError(exc) {
  const site = socialSiteName();
  const code = (String(exc?.message || "").match(/"detail":"([a-z_ ]+)"/) || [])[1] || "";
  if (exc?.status === 429) return "Сегодня больше нельзя отправлять заявки: не больше 50 в сутки, как на сайте.";
  if (exc?.status === 409 && code.startsWith("not linked")) return `Связь с ${site} потеряна: войдите через ${site} ещё раз.`;
  return FRIEND_REFUSALS[code] || `${site} не ответил. Попробуйте ещё раз.`;
}

/** Строка заявки: входящая — «Принять» и «Отклонить», исходящая — «Отменить заявку». Сам удалил аккаунт — пометка
 *  «Профиль удалён», а во входящей только «Отклонить»: в друзья его нельзя */
function _requestItem(u, kind) {
  const verify = u.verified ? `<i class="fas fa-circle-check ed-user__verify" title="Подтверждённая страница" aria-label="Подтверждённая страница"></i>` : "";
  const meta = u.deleted ? DELETED_MARK : esc(u.location || (kind === "incoming" ? "хочет добавить вас в друзья" : "заявка отправлена"));
  const actions = kind === "incoming"
    ? `${u.deleted ? "" : `<button type="button" class="ed-btn ed-btn--primary ed-btn--sm" data-friend-accept="${u.id}">Принять</button>`}
       <button type="button" class="ed-btn ed-btn--ghost ed-btn--sm" data-friend-decline="${u.id}">Отклонить</button>`
    : `<button type="button" class="ed-btn ed-btn--ghost ed-btn--sm" data-friend-cancel="${u.id}">Отменить заявку</button>`;
  return `
    <div class="ed-user friends__item friends__item--wrap" data-user-id="${u.id}">
      <a class="ed-ava ed-ava--lg friends__ava" href="${esc(u.profile_path)}" tabindex="-1" aria-hidden="true">${_avaInner(u)}</a>
      <div class="ed-user__info">
        <a class="ed-user__name" href="${esc(u.profile_path)}"><span class="ed-user__text">${esc(u.name)}</span>${verify}</a>
        <div class="ed-user__meta">${meta}</div>
      </div>
      <div class="friends__actions">${actions}</div>
    </div>`;
}

/** «Возможные друзья» сбоку — как на странице друзей соцсети */
function _friendsSuggestPanel(items) {
  if (!items?.length) return "";
  return `
    <section class="ed-panel ed-panel--flush" aria-labelledby="avFriendsSuggestHead">
      <div class="ed-panel__head"><span id="avFriendsSuggestHead">Возможные друзья</span></div>
      <div class="ed-panel__body">
        ${items.map(u => {
          const meta = u.mutual ? `${u.mutual} ${_plural(u.mutual, MUTUAL_FORMS)}` : (u.location || "");
          return `
          <div class="ed-user ed-user--compact friends-suggest" data-user-id="${u.id}">
            <a class="ed-ava friends-suggest__ava" href="${esc(u.profile_path)}" tabindex="-1" aria-hidden="true">${_avaInner(u)}</a>
            <div class="ed-user__info">
              <a class="ed-user__name" href="${esc(u.profile_path)}"><span class="ed-user__text">${esc(u.name)}</span></a>
              <div class="friends-suggest__meta">${esc(meta)}</div>
            </div>
            ${u.sent ? `<span class="friends-suggest__sent">Заявка отправлена</span>`
              : `<button type="button" class="ed-iconbtn ed-iconbtn--tonal" data-friend-add="${u.id}" aria-label="Добавить ${esc(u.name)} в друзья" title="Добавить в друзья"><i class="fas fa-user-plus" aria-hidden="true"></i></button>`}
          </div>`;
        }).join("")}
      </div>
    </section>`;
}

/** Страница «Друзья» (/my/friends) из GET /account/friends: вкладки «Все», «В сети», «Заявки»,
 *  «Исходящие», поиск, сбоку «Смотрят сейчас» и «Возможные друзья»; действия — /account/friends/….
 *  Гость — окно входа, без связи с соцсетью — «Войти через …»; строки — по av:presence и av:friendship */
export async function viewMyFriends() {
  ctx.setActive("my-friends");
  if (!ctx.state.user) { openGate("friends"); ctx.nav("/login?next=/my/friends"); return; }
  const site = socialSiteName();
  const outcome = new URLSearchParams(location.search).get("as");
  const notice = AS_LOGIN_ERRORS[outcome]?.(site) || "";
  // Сообщение о входе показываем один раз: после обновления страницы его не должно быть
  if (outcome) history.replaceState(null, "", "/my/friends");
  const searchUrl = `${socialSiteUrl()}/search`;
  ctx.outlet.innerHTML = `
    <div class="page friends-page">
      <div class="page__main">
        ${_pageHead("Друзья", "",
          `<a class="ed-btn ed-btn--secondary" href="${esc(searchUrl)}" target="_blank" rel="noopener"><i class="fas fa-user-plus" aria-hidden="true"></i>Найти друзей</a>`)}
        ${notice ? `<div class="ed-note ed-note--danger" role="alert"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div>${esc(notice)}</div></div>` : ""}
        <section class="ed-panel friends" id="avFriends">${ctx.loadingBlock("Загружаем друзей…")}</section>
      </div>
      <aside class="page__side page__side--sticky" id="avFriendsSide"></aside>
    </div>`;
  const box = ctx.outlet.querySelector("#avFriends");
  const side = ctx.outlet.querySelector("#avFriendsSide");
  let data = null;
  // Заявки грузятся, когда открывают их вкладку; после изменений дружбы — заново
  const pending = { incoming: null, outgoing: null };
  let suggestions = null;
  let filter = "all";
  let query = "";
  let loadedAt = 0;
  let linked = true;
  let noticeTimer = 0;

  const empty = (icon, title, text, action = "") => `
    <div class="ed-empty friends__empty">
      <div class="ed-empty__icon"><i class="${icon}" aria-hidden="true"></i></div>
      <div class="ed-empty__title">${esc(title)}</div>
      <div class="ed-empty__text">${esc(text)}</div>
      ${action ? `<div class="ed-empty__action">${action}</div>` : ""}
    </div>`;

  // Ошибка действия — заметкой в карточке, сама скрывается
  const showNotice = (text) => {
    const el = box.querySelector(".friends__notice");
    if (!el) return;
    el.querySelector("div").textContent = text;
    el.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { el.hidden = true; }, 6000);
  };

  // Карточка с вкладками и поиском строится один раз: поиск не теряет фокус, когда меняются строки
  const frame = () => {
    box.innerHTML = `
      <nav class="ed-tabs ed-tabs--line friends__tabs" aria-label="Списки друзей">
        <button type="button" class="ed-tabs__item" data-filter="all">Все<span class="friends__count" data-count="all"></span></button>
        <button type="button" class="ed-tabs__item" data-filter="online">В сети<span class="friends__count" data-count="online"></span></button>
        <button type="button" class="ed-tabs__item" data-filter="incoming">Заявки<span class="ed-tabs__count" data-count="incoming" hidden></span></button>
        <button type="button" class="ed-tabs__item" data-filter="outgoing">Исходящие<span class="friends__count" data-count="outgoing"></span></button>
      </nav>
      <div class="ed-search friends__search" role="search">
        <i class="ed-search__icon fas fa-search" aria-hidden="true"></i>
        <input class="ed-search__input" type="search" placeholder="Поиск среди друзей" aria-label="Поиск среди друзей" autocomplete="off" />
      </div>
      <div class="ed-note ed-note--danger friends__notice" role="alert" hidden><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div></div></div>
      <div class="friends__list"></div>
      <div class="friends__nothing"></div>`;
    box.querySelector(".ed-search__input").addEventListener("input", (e) => { query = e.target.value; paint(); });
  };

  const loadPending = async (kind) => {
    try {
      pending[kind] = await _fetchJson(`/account/friends/requests?type=${kind}`);
    } catch (exc) {
      pending[kind] = { items: [], total: data?.requests?.[kind] || 0, failed: true };
    }
    if (data) data.requests = { ...data.requests, [kind]: pending[kind].total ?? pending[kind].items.length };
    if (box.isConnected && data) paint();
  };

  const loadSuggestions = async () => {
    try {
      suggestions = (await _fetchJson("/account/friends/suggestions")).items || [];
    } catch (_) {
      suggestions = [];
    }
    if (box.isConnected && data) paint();
  };

  const paint = () => {
    const items = data.items;
    const online = items.filter(_friendOnline);
    const counts = data.requests || { incoming: 0, outgoing: 0 };
    const q = query.trim().toLocaleLowerCase("ru");
    const match = (f) => !q || f.name.toLocaleLowerCase("ru").includes(q);
    box.querySelectorAll("[data-filter]").forEach(b => {
      const on = b.dataset.filter === filter;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    box.querySelector('[data-count="all"]').textContent = items.length;
    box.querySelector('[data-count="online"]').textContent = online.length;
    const incoming = box.querySelector('[data-count="incoming"]');
    incoming.textContent = counts.incoming || "";
    incoming.hidden = !counts.incoming;
    box.querySelector('[data-count="outgoing"]').textContent = counts.outgoing || 0;
    const list = box.querySelector(".friends__list");
    const nothing = box.querySelector(".friends__nothing");
    if (filter === "incoming" || filter === "outgoing") {
      const page = pending[filter];
      if (!page) {
        list.innerHTML = "";
        nothing.innerHTML = ctx.loadingBlock("Загружаем заявки…");
      } else {
        const shown = page.items.filter(match);
        list.innerHTML = shown.map(u => _requestItem(u, filter)).join("");
        nothing.innerHTML = shown.length ? ""
          : page.failed ? empty("fas fa-user-clock", "Не удалось загрузить заявки", `${site} не ответил. Попробуйте чуть позже.`)
          : q ? empty("fas fa-search", "Никого не нашли", "Проверьте написание имени.")
          : filter === "incoming" ? empty("fas fa-user-clock", "Новых заявок нет", "Здесь появятся люди, которые хотят добавить вас в друзья.")
          : empty("fas fa-paper-plane", "Исходящих заявок нет", "Здесь появятся заявки, которые вы отправили.");
      }
    } else {
      const shown = (filter === "online" ? online : items).filter(match);
      list.innerHTML = shown.map(_friendItem).join("");
      nothing.innerHTML = shown.length ? ""
        : q ? empty("fas fa-search", "Никого не нашли", "Проверьте написание имени или поищите среди всех пользователей.",
            `<a class="ed-btn ed-btn--secondary" href="${esc(searchUrl)}" target="_blank" rel="noopener">Искать везде</a>`)
        : !items.length ? empty("fas fa-user-group", `В ${site} у вас пока нет друзей`,
            `Добавьте друзей в ${site} — здесь появится, кто из них на AsoPlay и что смотрит.`,
            `<a class="ed-btn ed-btn--primary" href="${esc(searchUrl)}" target="_blank" rel="noopener">Найти друзей</a>`)
        : empty("fas fa-circle", "Сейчас никого нет в сети", `Здесь появятся друзья, которые сейчас на AsoPlay или в ${site}.`);
    }
    side.innerHTML = _friendsWatchPanel(items) + _friendsSuggestPanel(suggestions);
  };

  const load = async () => {
    let fresh;
    try {
      fresh = await _fetchJson("/account/friends");
    } catch (_) {
      if (!box.isConnected) return;
      // Уже показанный список не стираем из-за одного сбоя обновления
      if (!data) box.innerHTML = empty("fas fa-user-group", "Не удалось загрузить друзей", `${site} не ответил. Обновите страницу чуть позже.`,
        `<a class="ed-btn ed-btn--primary" href="/my/friends">Повторить</a>`);
      return;
    }
    if (!box.isConnected) return;
    loadedAt = Date.now();
    if (!fresh.connected) {
      linked = false;
      data = null;
      side.innerHTML = "";
      box.innerHTML = empty("fas fa-user-group", `Друзья — из ${site}`,
        `Войдите через ${site}, чтобы видеть друзей: кто сейчас на AsoPlay, кто в сети и что смотрят.`,
        `<a class="ed-btn ed-btn--primary" href="${esc(_asLoginUrl("/my/friends"))}">Войти через ${esc(site)}</a>`);
      return;
    }
    if (!data) frame();
    data = fresh;
    pending.incoming = pending.outgoing = null;
    if (filter === "incoming" || filter === "outgoing") loadPending(filter);
    if (suggestions === null) loadSuggestions();
    paint();
  };

  // Действие с дружбой: кнопка ждёт ответа, ошибка — заметкой; изменения у второго человека и списки
  // приходят событием соцсети profile_friend (av:friendship)
  const act = async (button, method, path, done) => {
    button.disabled = true;
    try {
      const result = await _fetchJson(path, { method });
      if (data && Number.isInteger(result?.friend_requests)) data.requests = { ...data.requests, incoming: result.friend_requests };
      done(result);
    } catch (exc) {
      showNotice(_friendActionError(exc));
      button.disabled = false;
    }
  };
  const dropPending = (kind, id) => {
    const page = pending[kind];
    if (!page) return;
    page.items = page.items.filter(u => u.id !== id);
    page.total = Math.max(0, (page.total || 1) - 1);
    data.requests = { ...data.requests, [kind]: page.total };
  };

  const closeMenus = (except) => box.querySelectorAll(".friends__menu").forEach(pop => {
    if (pop === except) return;
    pop.hidden = true;
    pop.parentElement.querySelector("[data-friend-menu]")?.setAttribute("aria-expanded", "false");
  });
  box.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-filter]");
    if (tab && data) {
      filter = tab.dataset.filter;
      if ((filter === "incoming" || filter === "outgoing") && !pending[filter]) loadPending(filter);
      paint();
      return;
    }
    const write = e.target.closest("[data-friend-write]");
    if (write && data) {
      const f = data.items.find(x => x.id === Number(write.dataset.friendWrite));
      if (f) _openWriteDialog(f);
      return;
    }
    const accept = e.target.closest("[data-friend-accept]");
    if (accept) {
      const id = Number(accept.dataset.friendAccept);
      act(accept, "POST", `/account/friends/${id}/accept`, () => { dropPending("incoming", id); paint(); load(); });
      return;
    }
    const decline = e.target.closest("[data-friend-decline]");
    if (decline) {
      const id = Number(decline.dataset.friendDecline);
      act(decline, "POST", `/account/friends/${id}/decline`, () => { dropPending("incoming", id); paint(); });
      return;
    }
    const cancel = e.target.closest("[data-friend-cancel]");
    if (cancel) {
      const id = Number(cancel.dataset.friendCancel);
      act(cancel, "DELETE", `/account/friends/${id}`, () => { dropPending("outgoing", id); paint(); });
      return;
    }
    const remove = e.target.closest("[data-friend-remove]");
    if (remove && data) {
      closeMenus();
      const id = Number(remove.dataset.friendRemove);
      const f = data.items.find(x => x.id === id);
      confirmWithCountdown({
        title: "Удалить из друзей?",
        body: `${f?.name || "Этот человек"} пропадёт из друзей здесь и в ${site}.`,
        countdownSec: 2,
        yesLabel: "Удалить",
        onConfirm: async () => {
          try {
            await _fetchJson(`/account/friends/${id}`, { method: "DELETE" });
            data.items = data.items.filter(x => x.id !== id);
            paint();
          } catch (exc) {
            showNotice(_friendActionError(exc));
          }
        },
      });
      return;
    }
    const more = e.target.closest("[data-friend-menu]");
    if (more) {
      const pop = more.parentElement.querySelector(".friends__menu");
      closeMenus(pop);
      pop.hidden = !pop.hidden;
      more.setAttribute("aria-expanded", String(!pop.hidden));
      if (!pop.hidden) { _fitMenu(pop); pop.querySelector(".ed-menu__item")?.focus({ preventScroll: true }); }
      return;
    }
    if (e.target.closest(".friends__menu .ed-menu__item")) closeMenus();
  });
  side.addEventListener("click", (e) => {
    const add = e.target.closest("[data-friend-add]");
    if (!add) return;
    const id = Number(add.dataset.friendAdd);
    act(add, "POST", `/account/friends/${id}`, () => {
      const u = suggestions?.find(x => x.id === id);
      if (u) u.sent = true;
      pending.outgoing = null;
      data.requests = { ...data.requests, outgoing: (data.requests?.outgoing || 0) + 1 };
      paint();
    });
  });
  // Друг зашёл, вышел, начал или перестал смотреть — строка и «Смотрят сейчас» меняются сразу
  const onPresence = (e) => {
    if (data && _applyFriendPresence(data.items, e.detail)) paint();
  };
  const onSocialPresence = (e) => {
    if (data && _applySocialPresence(data.items, e.detail)) paint();
  };
  // Заявка, новый друг, отмена или удаление, друг сам удалил аккаунт — где бы это ни случилось, список и заявки
  // перечитываем
  const onFriendship = () => {
    if (!linked) return;
    suggestions = null;
    load();
  };
  const onVisible = () => {
    if (linked && document.visibilityState === "visible" && Date.now() - loadedAt > FRIENDS_STALE) load();
  };
  const onOutside = (e) => { if (!e.target.closest(".friends__menu-wrap")) closeMenus(); };
  const onKey = (e) => { if (e.key === "Escape") closeMenus(); };
  document.addEventListener("av:presence", onPresence);
  document.addEventListener("av:social-presence", onSocialPresence);
  document.addEventListener("av:friendship", onFriendship);
  document.addEventListener("av:friend-deleted", onFriendship);
  document.addEventListener("visibilitychange", onVisible);
  document.addEventListener("pointerdown", onOutside);
  document.addEventListener("keydown", onKey);
  // Занимаем state.current до первого await: роутер снимает подписки при уходе со страницы
  ctx.state.current = {
    destroy: () => {
      clearTimeout(noticeTimer);
      document.removeEventListener("av:presence", onPresence);
      document.removeEventListener("av:social-presence", onSocialPresence);
      document.removeEventListener("av:friendship", onFriendship);
      document.removeEventListener("av:friend-deleted", onFriendship);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("keydown", onKey);
    },
  };
  await load();
}

// Блок «Друзья» на странице тайтла: кто смотрит его сейчас и у кого он в списках. Пусто — блок скрыт.
// Открытый тайтл один, поэтому события живого соединения раздаёт ему одна подписка на весь модуль.
let _titleFriends = null;

/** Порядок блока «Друзья» тайтла: сначала смотрящие сейчас (now), затем по статусу (TITLE_STATUS_ORDER,
 *  без статуса — в конце), затем по имени (ru) */
function _titleFriendOrder(a, b) {
  return (b.now - a.now)
    || (TITLE_STATUS_ORDER[a.status] ?? 9) - (TITLE_STATUS_ORDER[b.status] ?? 9)
    || a.name.localeCompare(b.name, "ru");
}

document.addEventListener("av:presence", (e) => _titleFriends?.presence(e.detail));
document.addEventListener("av:friend-deleted", (e) => _titleFriends?.deleted(e.detail?.user_id));
document.addEventListener("visibilitychange", () => _titleFriends?.visible());

/** Вход закрыт: блок «Друзья» страницы тайтла (имена и статусы друзей) — не для гостя; убрать сразу, а не ждать
 *  перестройки страницы (её откладывает играющее видео) */
function _dropTitleFriends() {
  _titleFriends = null;
  const box = document.querySelector("#avTitleFriends");
  if (box) { box.hidden = true; box.innerHTML = ""; }
}

/** Блок «Друзья» на странице тайтла (вошедшему, когда вход — через соцсеть): друзья, у кого тайтл в списках, — со
 *  статусом из списка, и кто смотрит его сейчас на AsoPlay — живьём по присутствию; удаливший аккаунт уходит.
 *  alive() — страница тайтла ещё открыта */
export async function renderTitleFriends(malId, alive) {
  const box = document.querySelector("#avTitleFriends");
  if (!box || !ctx.state.user || !authConfig.as_login) return;
  let items = [];
  let total = 0;
  let loadedAt = 0;
  const paint = () => {
    const shown = items.slice(0, TITLE_FRIENDS_MAX);
    box.hidden = !shown.length;
    box.innerHTML = shown.length ? `
      <div class="ed-panel__head"><span id="avTitleFriendsHead">Друзья</span>${total > shown.length ? `<span class="ep-count">${total}</span>` : ""}</div>
      <div class="ed-panel__body">
        <ul class="title-friends__list">
          ${shown.map(f => `
            <li><a class="title-friend" href="${esc(f.profile_path)}">
              ${_friendAva({ ...f, on_asoplay: !!f.now, social: null })}
              <span class="title-friend__text"><span class="title-friend__name">${esc(f.name)}</span><span class="title-friend__status${f.now ? " is-client" : ""}">${f.now ? "Смотрит сейчас" : esc(TITLE_FRIEND_STATUS[f.status] || "")}</span></span>
            </a></li>`).join("")}
        </ul>
      </div>` : "";
  };
  const load = async () => {
    let data;
    try { data = await _fetchJson(`/account/friends/title/${malId}`); } catch (_) { return; }
    if (_titleFriends !== view || !alive() || !box.isConnected) return;  // вход закрыт или страница другая
    items = data?.items || [];
    total = data?.total || items.length;
    loadedAt = Date.now();
    paint();
  };
  const view = {
    // Друг начал смотреть этот тайтл — появляется с «Смотрит сейчас»; перестал — остаётся, если тайтл
    // у него в списках
    presence(ev) {
      if (_titleFriends !== view) return;
      if (!alive() || !box.isConnected) { _titleFriends = null; return; }
      const uid = ev?.user?.id;
      if (!uid) return;
      const now = !!(ev.on_asoplay && ev.watching?.mal_id === malId);
      const i = items.findIndex(f => f.id === uid);
      if (i >= 0) {
        if (items[i].now === now) return;
        items[i].now = now;
        if (!now && !items[i].status) { items.splice(i, 1); total = Math.max(0, total - 1); }
      } else if (now) {
        items.push({ ...ev.user, now: true, status: null });
        total += 1;
      } else {
        return;
      }
      items.sort(_titleFriendOrder);
      paint();
    },
    visible() {
      if (_titleFriends !== view) return;
      if (!alive() || !box.isConnected) { _titleFriends = null; return; }
      if (document.visibilityState === "visible" && Date.now() - loadedAt > FRIENDS_STALE) load();
    },
    // Друг сам удалил аккаунт — его списков больше не видно: из блока он уходит
    deleted(uid) {
      if (_titleFriends !== view) return;
      if (!alive() || !box.isConnected) { _titleFriends = null; return; }
      const i = items.findIndex(f => f.id === uid);
      if (i < 0) return;
      items.splice(i, 1);
      total = Math.max(0, total - 1);
      paint();
    },
  };
  _titleFriends = view;
  await load();
}

// ==== public profile ====
/** Строка счётчиков профиля: «N в списках, N просмотрено, N в избранном»; в списках — сумма пяти списков
 *  страницы «Мои списки» */
function _profileStats(counts) {
  const inLists = LIST_ORDER_MYLISTS.reduce((n, s) => n + (counts[s] || 0), 0);
  return [`${inLists} в списках`, `${counts.completed || 0} просмотрено`, `${counts.favorite || 0} в избранном`].join(", ");
}

/** Человек сам удалил аккаунт — как profile/deleted.tpl соцсети: имя, аватар (фото сервер отдаёт только вошедшим, гостю
 *  — буква) и «Профиль удалён пользователем»; списков и активности нет */
function _profileDeleted(user) {
  _profileShown = null;
  ctx.outlet.innerHTML = `
    <div class="page-stack profile-page">
      <section class="ed-panel deleted-profile" aria-labelledby="avProfileName">
        <div class="ed-empty">
          ${_avatarHtml(user, "deleted-profile__ava")}
          <h1 class="ed-empty__title deleted-profile__name" id="avProfileName">${esc(user.name || user.handle)}</h1>
          <div class="ed-empty__text deleted-profile__note"><i class="fas fa-user-slash" aria-hidden="true"></i>Профиль удалён пользователем</div>
          <div class="ed-empty__action"><a href="/" class="ed-btn ed-btn--secondary">На главную</a></div>
        </div>
      </section>
    </div>`;
  _upgradeAvatars(ctx.outlet, user.avatar || "");
}

// Открытый сейчас профиль ({id, handle, lists}): его хозяин сам удалил аккаунт (кадр friend_deleted друзьям) — профиль
// перерисовывается заглушкой, списки и активность уходят сразу, а не при следующем переходе
let _profileShown = null;
document.addEventListener("av:friend-deleted", (e) => {
  const shown = _profileShown;
  if (shown && shown.id === e.detail?.user_id && document.querySelector(".profile-page")) {
    viewProfile(shown.handle, { lists: shown.lists });
  }
});

/** Профиль @handle: GET /profile/{handle}/summary (days=30 на экране до 720px, иначе 365), списки по
 *  вкладкам из /profile/{handle}/lists и активность; скрытое приватностью видит только хозяин.
 *  Ошибка 5xx — «временно недоступен», другая — 404; удалённый — заглушка; lists — прокрутка к спискам */
export async function viewProfile(handle, { lists = false } = {}) {
  _profileShown = null;
  ctx.setActive(null);
  let data;
  try {
    const period = window.matchMedia("(max-width: 720px)").matches ? 30 : 365;
    data = await _fetchJson(`/profile/${encodeURIComponent(handle)}/summary?days=${period}`);
  } catch (exc) {
    // 5xx — соцсеть или сервер сейчас не ответили: это не «профиля нет», страница повторит запрос
    ctx.outlet.innerHTML = ctx.errorPage((exc?.status || 0) >= 500 ? {
      code: String(exc.status),
      title: "Профиль временно недоступен",
      message: "Не удалось получить данные профиля. Попробуйте повторить чуть позже.",
      action: { href: location.pathname, label: "Повторить" },
      secondary: { href: "/", label: "На главную" },
    } : {
      code: "404",
      title: "Профиль не найден",
      message: `Пользователь @${handle} не существует или был удалён.`,
      action: { href: "/", label: "На главную" },
      variant: "confused",
    });
    return;
  }
  if (data.deleted) {
    _profileDeleted(data.user);
    return;
  }
  const { user, is_owner, privacy, counts, activity } = data;
  _profileShown = { id: user.id, handle, lists };
  const listsHidden = privacy.hide_lists && !is_owner;
  const activityHidden = privacy.hide_activity && !is_owner;
  ctx.setActive(is_owner ? "profile" : null);

  const tabs = counts ? LIST_ORDER.map(s => {
    const label = LIST_LABELS[s].one;
    const c = counts[s] || 0;
    return `<button type="button" class="ed-tabs__item seg-item" data-status="${s}" aria-pressed="false">
      ${esc(label)}${c ? `<span class="ed-tabs__count">${c}</span>` : ""}
    </button>`;
  }).join("") : "";
  const stats = !listsHidden && counts ? _profileStats(counts) : "";

  ctx.outlet.innerHTML = `
    <div class="page-stack profile-page">
      <section class="ed-panel profile-hero" aria-labelledby="avProfileName">
        ${_avatarHtml(user, "ed-ava--lg profile-ava")}
        <div class="profile-info">
          <h1 class="profile-name" id="avProfileName">${esc(user.name || ("@" + user.handle))}</h1>
          <div class="profile-handle">@${esc(user.handle)}</div>
          ${stats ? `<p class="profile-stats">${esc(stats)}</p>` : ""}
        </div>
        ${is_owner ? `<a class="ed-btn ed-btn--secondary profile-privacy" href="/my/settings/privacy"><i class="fas fa-lock" aria-hidden="true"></i>Приватность</a>` : ""}
      </section>

      <div class="ed-tabs ed-tabs--line profile-nav" role="group" aria-label="Раздел профиля">
        <button type="button" class="ed-tabs__item is-active" data-profile-mode="overview" aria-pressed="true">Обзор</button>
        <button type="button" class="ed-tabs__item" data-profile-mode="diary" aria-pressed="false">Дневник активности</button>
      </div>
      <div class="profile-content" data-mode="overview">
        <section class="ed-panel profile-library" aria-labelledby="avLibraryTitle">
          <div class="ed-panel__head"><h2 id="avLibraryTitle">Списки</h2></div>
          <div class="ed-panel__body">
            ${listsHidden
              ? _privacyGate("Списки скрыты настройками приватности.")
              : `<div class="ed-tabs tabs-wrap profile-seg" id="avProfileTabs">${tabs}</div>
                 <div id="avProfileList" class="profile-list-stage" aria-live="polite"></div>`}
          </div>
        </section>

        ${activityHidden
          ? _privacyGate("Активность скрыта настройками приватности.", "profile-activity-gate")
          : `<section id="avProfileActivity" class="ed-panel activity-box" aria-label="Активность"></section>`}
      </div>
    </div>`;
  _upgradeAvatars(ctx.outlet, user.avatar || "");

  const profile = ctx.outlet.querySelector(".profile-page");
  const content = profile.querySelector(".profile-content");
  const setMode = (mode) => {
    content.dataset.mode = mode;
    profile.querySelectorAll("[data-profile-mode]").forEach(button => {
      const selected = button.dataset.profileMode === mode;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
  };
  profile.querySelectorAll("[data-profile-mode]").forEach(button => {
    button.addEventListener("click", () => {
      const box = profile.querySelector("#avProfileActivity");
      if (box?.querySelector(".gh-view-btn")) _switchActivityMode(box, button.dataset.profileMode);
      else setMode(button.dataset.profileMode);
    });
  });

  if (!listsHidden && counts) {
    const listCache = new Map();
    let listSeq = 0;

    const buildListHtml = (r) => {
      if (r.hidden) {
        return {
          html: _privacyGate("Списки скрыты настройками приватности."),
          items: [],
        };
      }
      if (!r.items.length) {
        return {
          html: ctx.errorPage({
            title: "В этом списке пока пусто",
            message: is_owner ? "Выберите статус на странице аниме, и тайтл появится здесь." : "Пользователь ещё не добавил сюда тайтлы.",
            icon: "fas fa-list",
          }),
          items: [],
        };
      }
      const grid = document.createElement("div");
      grid.className = "ed-grid av-grid";
      r.items.forEach(v => grid.appendChild(ctx.makeCard({
        mal_id: v.mal_id, title: v.title || "", _ru: v.title || "",
        images: { jpg: { large_image_url: v.poster_url } },
      })));
      return { html: grid.outerHTML, items: r.items };
    };

    const paintList = (status, html, items = [], seq = listSeq) => {
      const list = profile.querySelector("#avProfileList");
      if (!list) return;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      const hadRealContent = !!list.querySelector(".profile-list-panel:not(.profile-list-loading)");
      const h = list.offsetHeight;
      if (h > 0) list.style.minHeight = `${h}px`;

      const swap = () => {
        if (seq !== listSeq || !profile.isConnected) return;
        list.dataset.status = status;
        list.innerHTML = `<div class="profile-list-panel">${html}</div>`;
        const grid = list.querySelector(".av-grid");
        if (grid && items.length && ctx.enrichWithShiki) ctx.enrichWithShiki(grid, items);
        requestAnimationFrame(() => {
          list.classList.remove("is-switching", "is-loading");
          list.removeAttribute("aria-busy");
          list.style.minHeight = "";
        });
      };

      if (reduce || !hadRealContent) {
        swap();
        return;
      }
      list.classList.add("is-switching");
      window.setTimeout(swap, 130);
    };

    const loadTab = async (status) => {
      const list = profile.querySelector("#avProfileList");
      if (!list) return;
      const seq = ++listSeq;

      const cached = listCache.get(status);
      if (cached) {
        paintList(status, cached.html, cached.items);
        return;
      }

      list.setAttribute("aria-busy", "true");
      if (list.innerHTML.trim()) {
        list.classList.add("is-loading");
      } else {
        list.innerHTML = `<div class="profile-list-panel profile-list-loading">${ctx.loadingBlock()}</div>`;
      }

      try {
        const r = await _fetchJson(`/profile/${encodeURIComponent(handle)}/lists?status=${status}`);
        if (seq !== listSeq) return;
        const next = buildListHtml(r);
        listCache.set(status, next);
        paintList(status, next.html, next.items);
      } catch (_) {
        if (seq !== listSeq) return;
        paintList(status, ctx.errorPage({
          title: "Не удалось загрузить список",
          message: "Сервер не ответил. Обновите страницу.",
          variant: "sad",
        }));
      }
    };
    const tabsEl = profile.querySelector("#avProfileTabs");
    const initial = LIST_ORDER_MYLISTS.find(s => (counts[s] || 0) > 0) || "watching";
    [...tabsEl.querySelectorAll(".seg-item")].forEach(el => {
      el.classList.toggle("is-active", el.dataset.status === initial);
      el.setAttribute("aria-pressed", String(el.dataset.status === initial));
      el.addEventListener("click", (e) => {
        e.preventDefault();
        [...tabsEl.querySelectorAll(".seg-item")].forEach(x => {
          x.classList.toggle("is-active", x === el);
          x.setAttribute("aria-pressed", String(x === el));
        });
        loadTab(el.dataset.status);
      });
    });
    loadTab(initial);
    // Свой профиль: запись списка сменилась (кадр «lists») — счётчики, строка итогов и открытая вкладка обновляются
    // на месте; открытая вкладка перерисовывается, когда придёт новый список, без экрана загрузки
    if (is_owner) {
      const stage = profile.querySelector("#avProfileList");
      _liveLists = {
        root: stage,
        apply: async () => {
          listCache.clear();
          const current = stage.dataset.status;
          const seq = ++listSeq;
          const [r, fresh] = await Promise.all([
            current ? _fetchJson(`/profile/${encodeURIComponent(handle)}/lists?status=${current}`).catch(() => null) : null,
            _freshListCounts(),
          ]);
          if (r && seq === listSeq) {
            const next = buildListHtml(r);
            listCache.set(current, next);
            paintList(current, next.html, next.items, seq);
          }
          if (fresh) {
            _paintTabCounts(tabsEl, fresh);
            const statsEl = profile.querySelector(".profile-stats");
            if (statsEl) statsEl.textContent = _profileStats(fresh);
          }
        },
      };
    }
  }

  if (!activityHidden) {
    const box = profile.querySelector("#avProfileActivity");
    if (box) {
      box._paintProfileMode = setMode;
      box._openDiary = (chooseMonth = false) => {
        _switchActivityMode(box, "diary", { preservePeriod: !chooseMonth });
      };
      const fetchFn = async (days) => {
        try {
          return await _fetchJson(`/profile/${encodeURIComponent(handle)}/activity?days=${days}`);
        } catch (_) { return null; }
      };
      // Пагинированный recent для «Показать ещё» и фильтра — отдельный
      // эндпоинт, респектит приватность через is_owner check на сервере.
      box._fetchRecent = async ({ group, offset, limit, date }) => {
        try {
          let u = `/profile/${encodeURIComponent(handle)}/activity/recent`
                + `?offset=${offset}&limit=${limit}&group=${encodeURIComponent(group)}`;
          if (date) u += `&date=${encodeURIComponent(date)}`;
          return await _fetchJson(u);
        } catch (_) { return null; }
      };
      renderActivityGraph(box, activity, fetchFn);
    }
  }

  // /@handle/lists — сразу к спискам: «Аниме» в профиле соцсети ведёт сюда «во все списки»
  const library = lists && profile.querySelector(".profile-library");
  if (library) {
    const header = document.querySelector(".app-header");
    requestAnimationFrame(() => window.scrollTo({
      top: library.getBoundingClientRect().top + window.scrollY - (header?.offsetHeight || 0) - 12,
    }));
  }
}

const ACT_PERIODS = [30, 90, 180, 365];

const KIND_RU = {
  watch_start: "Начал просмотр",
  watch_continue: "Продолжил просмотр",
  list_add: "Добавил в список",
  list_move: "Перенёс между списками",
  list_remove: "Убрал из списка",
  favorite: "Добавил в избранное",
  unfavorite: "Убрал из избранного",
  rate: "Оценил аниме",
  complete: "Завершил",
};

const ACT_FILTER_GROUPS = [
  { key: "all",        label: "Все" },
  { key: "watch",      label: "Просмотр" },
  { key: "lists",      label: "Списки" },
  { key: "favorites",  label: "Избранное" },
  { key: "rate",       label: "Оценки" },
];

/** HTML ленты «История действий»: подряд идущие действия дня по одному тайтлу — группа (groupActivity);
 *  над новым днём — дата, у группы постер, ссылка /anime/{mal}/, «Серия N», время (UTC) и действия */
function _renderRecentGroups(items) {
  let previousDay = null;
  return groupActivity(items).map(group => {
    const heading = group.day !== previousDay && group.day
      ? `<div class="act-day-heading">${esc(_ruDateLong(group.day))}</div>` : "";
    previousDay = group.day;
    const title = group.title || (group.mal_id ? `Аниме #${group.mal_id}` : "Активность");
    const href = Number(group.mal_id) > 0 ? `/anime/${Number(group.mal_id)}/` : "";
    const poster = /^(https?:\/\/|\/(?!\/))/i.test(group.poster_url || "") ? group.poster_url : "";
    const episode = group.episodes.length === 1 ? group.episodes[0] : null;
    const art = `<span class="act-poster" aria-hidden="true"><span>${esc(Array.from(title)[0] || "")}</span>${poster ? `<img src="${esc(poster)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : ""}</span>`;
    return `<li class="act-entry">${heading}<article class="act-session">
      ${href ? `<a href="${href}" tabindex="-1" aria-hidden="true">${art}</a>` : art}
      <div class="act-session-body"><h3>${href ? `<a href="${href}">${esc(title)}</a>` : esc(title)}</h3>
        ${episode ? `<div class="act-episode">Серия ${esc(episode)}</div>` : ""}
        <ol class="act-events">${group.events.map(event => `<li>
          <time datetime="${esc(event.at || "")}" title="Время UTC">${esc((event.at || "").slice(11, 16))}</time>
          <span>${esc(KIND_RU[event.kind] || event.kind)}${!episode && event.episode_num ? `, серия ${esc(event.episode_num)}` : ""}</span></li>`).join("")}</ol>
      </div></article></li>`;
  }).join("");
}

/** Абсолютные пороги (как у GitHub) — интенсивность не пляшет по относительной
 *  шкале от максимума в периоде. 10+ действий за день = всегда самый насыщенный. */
function _bucketAbsolute(n) {
  if (!n) return 0;
  if (n >= 10) return 4;
  if (n >= 7)  return 3;
  if (n >= 4)  return 2;
  return 1;
}

const RU_MONTHS_SHORT = [
  "Янв", "Фев", "Мар", "Апр", "Май", "Июн",
  "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек",
];
const RU_WEEKDAYS_SUN_FIRST = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

/** Дата дня API («YYYY-MM-DD») по-русски полностью, по UTC: «5 ноября 2026 г.» */
function _ruDateLong(isoDate) {
  return dayDate(isoDate).toLocaleDateString("ru-RU", {
    day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  });
}
/** Слово «действие» в форме для числа n: «действие», «действия» или «действий» */
function _ruActionsWord(n) {
  const abs = Math.abs(n);
  const mod10 = abs % 10, mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return "действие";
  if ([2, 3, 4].includes(mod10) && ![12, 13, 14].includes(mod100)) return "действия";
  return "действий";
}

/** Кнопки периода из ACT_PERIODS («30 дней» … «Год») с data-days; у current — is-active и aria-pressed */
function _renderActPeriodTabs(current) {
  return ACT_PERIODS.map(d => {
    const cls = d === current ? "ed-tabs__item act-period is-active" : "ed-tabs__item act-period";
    return `<button type="button" class="${cls}" data-days="${d}" aria-pressed="${d === current}">${d === 365 ? "Год" : `${d} дней`}</button>`;
  }).join("");
}

/** GitHub contribution graph. Вс сверху, 7 подписей слева, месяцы сверху,
 *  адаптивный размер клеток через CSS grid + aspect-ratio. */
function _buildGhWeeks(days) {
  if (!days || !days.length) return { weeks: [], firstDayShift: 0 };
  const firstDay = dayDate(days[0].d);
  // Вс=0, Пн=1, … — GitHub показывает Вс сверху.
  const shift = firstDay.getUTCDay();
  const padded = Array(shift).fill(null).concat(days);
  while (padded.length % 7) padded.push(null);
  const weeks = [];
  for (let i = 0; i < padded.length; i += 7) weeks.push(padded.slice(i, i + 7));
  return { weeks, firstDayShift: shift };
}

/** Подписи месяцев над колонками графа: короткое имя над первой колонкой, чей первый день в новом
 *  месяце; первая колонка подписана, только если в ней от 4 дней её месяца и он не сменится в двух
 *  следующих колонках */
function _renderGhMonths(weeks) {
  // Над какой колонкой показать подпись месяца: первая колонка, в которую
  // попал хотя бы один день нового месяца (отличного от предыдущей колонки).
  let lastMonth = -1;
  const cells = weeks.map((w, col) => {
    // Находим первый реальный день в этой неделе
    const anyDay = w.find(d => d);
    if (!anyDay) return `<span class="gh-month"></span>`;
    const m = dayDate(anyDay.d).getUTCMonth();
    // Показываем только если месяц сменился и эта колонка не первая
    // (на первой можем подписать, если в ней ≥3 дня нового месяца — иначе
    // подпись наедет на пустые клетки; GitHub-эвристика).
    const isFirstCol = col === 0;
    const daysOfThisMonthInWeek = w.filter(d => d && dayDate(d.d).getUTCMonth() === m).length;
    const nextMonthSoon = isFirstCol && weeks.slice(1, 3).some(week => {
      const nextDay = week.find(Boolean);
      return nextDay && dayDate(nextDay.d).getUTCMonth() !== m;
    });
    const showLabel = m !== lastMonth && (!isFirstCol || (daysOfThisMonthInWeek >= 4 && !nextMonthSoon));
    if (showLabel) {
      lastMonth = m;
      return `<span class="gh-month">${RU_MONTHS_SHORT[m]}</span>`;
    }
    if (lastMonth === -1) lastMonth = m;
    return `<span class="gh-month"></span>`;
  }).join("");
  return cells;
}

/** Клетки графа по неделям: у дня — кнопка с уровнем gh-b0…gh-b4 (_bucketAbsolute), data-date/count,
 *  data-col/row, подписью «дата, N действий» и tabindex -1; клетки вне периода — пустые span.gh-pad */
function _renderGhCells(weeks) {
  // grid-auto-flow: column — clicks flow column by column (по неделям).
  // Каждая клетка — один день. Пустые (до первого дня периода) — "gh-cell gh-pad".
  return weeks.map((w, col) =>
    w.map((d, row) => {
      if (!d) return `<span class="gh-cell gh-pad" aria-hidden="true"></span>`;
      const b = _bucketAbsolute(d.n);
      const label = `${_ruDateLong(d.d)}, ${d.n} ${_ruActionsWord(d.n)}`;
      return `<button type="button" class="gh-cell gh-b${b}"
        tabindex="-1"
        data-date="${d.d}" data-count="${d.n}" data-col="${col}" data-row="${row}"
        aria-pressed="false" aria-label="${esc(label)}"></button>`;
    }).join("")
  ).join("");
}

/** Легенда графа «меньше … больше» из клеток пяти уровней gh-b0…gh-b4; скрыта от экранных чтецов */
function _renderGhLegend() {
  return `
    <div class="gh-legend" aria-hidden="true">
      <span class="gh-legend-txt">меньше</span>
      <span class="gh-cell gh-b0"></span>
      <span class="gh-cell gh-b1"></span>
      <span class="gh-cell gh-b2"></span>
      <span class="gh-cell gh-b3"></span>
      <span class="gh-cell gh-b4"></span>
      <span class="gh-legend-txt">больше</span>
    </div>`;
}

/** Серии дней: «Сейчас подряд» (totals.streak_current) и «Лучшая серия за период» (streak_best) */
function _renderGhStreaks(totals) {
  const cur = totals?.streak_current || 0;
  const best = totals?.streak_best || 0;
  const dayWord = n => n % 10 === 1 && n % 100 !== 11 ? "день" :
    ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "дня" : "дней");
  const curWord = dayWord(cur), bestWord = dayWord(best);
  return `
    <div class="gh-streaks">
      <div class="gh-streak">
        <i class="fas fa-fire" aria-hidden="true"></i>
        <span>Сейчас подряд: <b>${cur} ${curWord}</b></span>
      </div>
      <div class="gh-streak">
        <i class="fas fa-trophy" aria-hidden="true"></i>
        <span>Лучшая серия за период: <b>${best} ${bestWord}</b></span>
      </div>
    </div>`;
}

/** Граф активности как у GitHub: «N действий за период», подписи месяцев и дней недели (с Вс), клетки
 *  по неделям (--cols), легенда, серии дней и пустая подсказка #avGhTip */
function _renderGhView(totals, days, periodDays) {
  const periodLabel = { 30: "30 дней", 90: "90 дней", 180: "180 дней", 365: "год" }[periodDays] || `${periodDays}д`;
  const wordActions = _ruActionsWord(totals?.events || 0);
  const { weeks } = _buildGhWeeks(days);
  const cols = weeks.length;
  const monthsHtml = _renderGhMonths(weeks);
  const cellsHtml = _renderGhCells(weeks);
  const weekdaysHtml = RU_WEEKDAYS_SUN_FIRST.map(w => `<span>${w}</span>`).join("");

  return `
    <div class="gh-title">
      <b>${totals?.events || 0}</b> ${wordActions} за ${esc(periodLabel)}
    </div>
    <div class="gh-scroll">
      <div class="gh-grid" style="--cols:${cols}">
        <div class="gh-months" style="--cols:${cols}">${monthsHtml}</div>
        <div class="gh-weekdays">${weekdaysHtml}</div>
        <div class="gh-cells" role="group" aria-label="Активность по дням"
             style="--cols:${cols}">${cellsHtml}</div>
        ${_renderGhLegend()}
      </div>
    </div>
    ${_renderGhStreaks(totals)}
    <div class="gh-tip" id="avGhTip" role="tooltip" hidden></div>
  `;
}

/** Вид за 30 дней: календарь месяца month («YYYY-MM», calendarMonth), стрелки к соседним (без их дней —
 *  disabled), кнопки дней с уровнем и отметкой действий, легенда, итоги, серии и подсказка #avGhTip */
function _renderCalendar(activity, month) {
  const { cells, previous, next } = calendarMonth(activity.days, month);
  const first = dayDate(`${month}-01`);
  // "октябрь 2026 г." from toLocaleDateString would read as "Октябрь 2026 Г." once capitalised.
  const monthName = first.toLocaleDateString("ru-RU", { month: "long", timeZone: "UTC" });
  const title = `${monthName.charAt(0).toUpperCase()}${monthName.slice(1)} ${first.getUTCFullYear()}`;
  const arrow = (dir, target, label) => `<button type="button" class="ed-iconbtn act-month-arrow" data-month="${target || ""}" ${target ? "" : "disabled"} aria-label="${label}" title="${label}"><i class="fas fa-chevron-${dir}" aria-hidden="true"></i></button>`;
  return `<div class="act-calendar">
    <div class="act-month-head">${arrow("left", previous, "Предыдущий месяц")}<h3>${esc(title)}</h3>${arrow("right", next, "Следующий месяц")}</div>
    <div class="act-calendar-weekdays" aria-hidden="true">${["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map(d => `<span>${d}</span>`).join("")}</div>
    <div class="act-calendar-days" role="group" aria-label="Календарь активности">
      ${cells.map(({ day, number, col, row }) => day
        ? `<button type="button" class="gh-cell gh-b${_bucketAbsolute(day.n)}" tabindex="-1" data-date="${day.d}" data-count="${day.n}" data-col="${col}" data-row="${row}" aria-pressed="false" aria-label="${esc(`${_ruDateLong(day.d)}, ${day.n} ${_ruActionsWord(day.n)}`)}">${number}${day.n ? '<i aria-hidden="true"></i>' : ""}</button>`
        : `<span class="act-calendar-outside" aria-hidden="true">${number}</span>`).join("")}
    </div>${_renderGhLegend()}
  </div><div class="act-calendar-summary"><strong>${activity.totals?.events || 0}</strong><span>${_ruActionsWord(activity.totals?.events || 0)} за 30 дней</span>
    <span>Активных дней: <b>${activity.totals?.active_days || 0}</b></span>${_renderGhStreaks(activity.totals)}</div>
    <div class="gh-tip" id="avGhTip" role="tooltip" hidden></div>`;
}

/** Кнопки вида активности «График» (grid) и «Лента» (list); у текущего — is-active, aria-pressed */
function _renderViewToggle(view) {
  return `
    <div class="ed-tabs gh-view-toggle" role="group" aria-label="Вид активности">
      <button type="button" class="ed-tabs__item gh-view-btn${view === "grid" ? " is-active" : ""}"
              data-view="grid" aria-pressed="${view === "grid"}">График</button>
      <button type="button" class="ed-tabs__item gh-view-btn${view === "list" ? " is-active" : ""}"
              data-view="list" aria-pressed="${view === "list"}">Лента</button>
    </div>`;
}

/** Ставит вид активности view (grid или list), запоминает его в sessionStorage av_activity_view
 *  и перерисовывает блок; «Лента» сразу открывает дневник (container._openDiary) */
function _setActivityView(container, view) {
  container._view = view;
  try { sessionStorage.setItem("av_activity_view", view); } catch (_) {}
  // A feed is always the full diary, never the overview's four-entry preview.
  if (view === "list") container._openDiary?.();
  _paintActivity(container, container._activity);
}

/** Переводит активность профиля в mode (overview — обзор, diary — дневник; тот же — ничего), отменяя
 *  ждущий запрос периода. preservePeriod — режим берёт текущий период без загрузки; иначе грузит свой
 *  (_loadActivityPeriod, его промис и возвращается), а обзор возвращает вид «График» */
function _switchActivityMode(container, mode, { preservePeriod = false } = {}) {
  if (container._profileMode === mode) return;
  // Invalidate the previous tab's pending period request even on a cache hit.
  container._periodSeq = (container._periodSeq || 0) + 1;
  container._profileMode = mode;
  container._paintProfileMode?.(mode);
  if (preservePeriod) {
    container._periods[mode] = container._activity?.period_days || container._periods[mode];
    const status = container.querySelector(".act-status");
    if (status) status.textContent = "";
    return;
  }
  if (mode === "overview") _setActivityView(container, "grid");
  return _loadActivityPeriod(container, container._periods[mode]);
}

/** Активность за days дней из кэша или container._fetch (в профиле — /profile/{handle}/activity?days=);
 *  устаревший ответ отбрасывается, hidden — _hideActivity, сбой — текст в .act-status. Новый период
 *  сбрасывает месяц календаря и фильтр по дню (тогда лента перечитывается); блок перерисовывается */
async function _loadActivityPeriod(container, days) {
  const mode = container._profileMode;
  const seq = container._periodSeq = (container._periodSeq || 0) + 1;
  const status = container.querySelector(".act-status");
  if (status) status.textContent = "Загружаем…";
  const fresh = container._cache.get(days) || await container._fetch(days).catch(() => null);
  if (seq !== container._periodSeq || mode !== container._profileMode || !container.isConnected) return;
  if (fresh?.hidden) { _hideActivity(container); return; }
  if (fresh?.period_days === days && Array.isArray(fresh.days)) {
    container._cache.set(days, fresh);
    container._periods[mode] = days;
    const changed = container._activity?.period_days !== days;
    const hadDate = changed && !!container._dayFilter;
    if (changed) container._month = null;
    if (hadDate) container._dayFilter = null;
    _paintActivity(container, fresh);
    if (hadDate) _reloadRecent(container);
  } else {
    const currentStatus = container.querySelector(".act-status");
    if (currentStatus) currentStatus.textContent = "Не удалось загрузить период. Попробуйте ещё раз.";
  }
}

/** Главная точка входа. fetchFn(days) → новые данные графа. */
function renderActivityGraph(container, activity, fetchFn) {
  container._fetch = fetchFn || container._fetch;
  container._view = "grid";
  try { container._view = sessionStorage.getItem("av_activity_view") === "list" ? "list" : "grid"; } catch (_) {}
  container._cache = new Map();
  container._profileMode = "overview";
  container._periods = { overview: activity?.period_days || 365, diary: 30 };
  container._activity = activity;
  container._recentGroup = "all";
  container._recentItems = activity?.recent || [];
  container._recentHasMore = container._recentItems.length >= 10;
  if (activity) container._cache.set(activity.period_days, activity);
  if (container._view === "list") container._openDiary?.();
  _paintActivity(container, activity);

  container.addEventListener("click", async (e) => {
    const periodBtn = e.target.closest(".act-period");
    if (periodBtn && container._fetch) {
      await _loadActivityPeriod(container, Number(periodBtn.dataset.days));
      return;
    }
    const viewBtn = e.target.closest(".gh-view-btn");
    if (viewBtn) {
      const v = viewBtn.dataset.view;
      _setActivityView(container, v);
      return;
    }
    const monthBtn = e.target.closest("[data-month]");
    if (monthBtn?.dataset.month) {
      container._month = monthBtn.dataset.month;
      _paintActivity(container, container._activity);
      container.querySelector(`[data-month]:not(:disabled)`)?.focus();
    }
    if (e.target.closest("[data-open-diary]")) container._openDiary?.(true);
  });
  _reloadRecent(container);
}

/** Активность скрыли: отменяет ждущие запросы периода и ленты, чистит кэш и данные контейнера, а блок
 *  заменяет заметкой «Активность скрыта настройками приватности.» */
function _hideActivity(container) {
  container._recentSeq = (container._recentSeq || 0) + 1;
  container._periodSeq = (container._periodSeq || 0) + 1;
  container._cache.clear();
  container._recentItems = [];
  container._activity = null;
  container.innerHTML = `<div class="ed-panel__body">${_privacyGate("Активность скрыта настройками приватности.", "profile-activity-gate")}</div>`;
}

/** Перерисовывает блок по activity: шапка с периодами и видом; в виде «График» — календарь (30 дней)
 *  или граф; ниже «История действий» с фильтрами. Месяц календаря — прежний, если есть в днях, иначе
 *  последний; вешает обработчики, рисует ленту и прокручивает граф к последним неделям */
function _paintActivity(container, activity) {
  container._activity = activity;
  const { days = [], totals = {}, period_days = 365 } = activity || {};
  const view = container._view || "grid";
  container.dataset.period = period_days;
  container.dataset.view = view;
  if (!container._month || !days.some(d => d.d.startsWith(container._month))) {
    container._month = days[days.length - 1]?.d.slice(0, 7);
  }

  const filterTabs = ACT_FILTER_GROUPS.map(g =>
    `<button type="button" class="ed-chip act-filter-btn${g.key === container._recentGroup ? " is-active" : ""}" data-group="${g.key}" aria-pressed="${g.key === container._recentGroup}">${esc(g.label)}</button>`
  ).join("");

  // .act-top holds the head and the graph: in the overview it is a card above the lists and the history.
  container.innerHTML = `
    <div class="act-top">
    <div class="act-head">
      <h2>Активность</h2>
      <div class="act-head__tools">
        <div class="tabs-scroll"><div class="ed-tabs act-period-tabs" role="group" aria-label="Период">${_renderActPeriodTabs(period_days || 30)}</div></div>
        ${_renderViewToggle(view)}
      </div>
      <div class="act-status" role="status"></div>
    </div>
    ${view === "grid" ? `<section class="act-visual${period_days === 30 ? " is-calendar" : ""}" aria-label="График активности">${!days.length
      ? `<div class="ed-empty"><div class="ed-empty__icon"><i class="fas fa-chart-simple" aria-hidden="true"></i></div><div class="ed-empty__title">Активности пока нет</div><div class="ed-empty__text">За выбранный период ничего не произошло.</div></div>`
      : period_days === 30 ? _renderCalendar(activity, container._month) : _renderGhView(totals, days, period_days)}</section>` : ""}
    </div>
    <section class="act-diary" aria-label="История действий">
    <div class="act-recent-head">
      <h2 class="act-recent-title">История действий</h2>
      <div class="act-filter" role="group" aria-label="Тип действий">${filterTabs}</div>
    </div>
    <div class="ed-note gh-date-filter" id="avDateFilter" ${container._dayFilter ? "" : "hidden"}>
      <i class="fas fa-calendar-day" aria-hidden="true"></i>
      <span>Показано: <b id="avDateFilterText">${container._dayFilter ? esc(_ruDateLong(container._dayFilter)) : ""}</b></span>
      <button type="button" class="ed-iconbtn gh-date-clear" id="avDateClear" aria-label="Снять фильтр по дате" title="Снять фильтр по дате"><i class="fas fa-xmark" aria-hidden="true"></i></button>
    </div>
    <ol class="act-recent" id="avActRecent"></ol>
    <div class="ed-empty act-recent-empty" id="avActRecentEmpty" hidden>
      <div class="ed-empty__icon"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i></div>
      <div class="ed-empty__title">Действий пока нет</div>
      <div class="ed-empty__text">Здесь появятся просмотры, списки и оценки.</div>
    </div>
    <div class="act-recent-status" role="status"></div>
    <button type="button" class="ed-btn ed-btn--secondary act-more" id="avActMore" hidden>Показать ещё 10</button>
    <div class="act-end" id="avActEnd" hidden>Это вся активность</div>
    <button type="button" class="ed-btn ed-btn--ghost act-open-diary" data-open-diary>Вся активность<i class="fas fa-chevron-right" aria-hidden="true"></i></button>
    </section>`;

  _bindGhInteractions(container);
  // When the year does not fit, open the scrolled graph at its latest weeks.
  const graph = container.querySelector(".gh-scroll");
  if (graph) graph.scrollLeft = graph.scrollWidth;
  _bindRecentList(container);
  _paintRecent(container);
}

// ==== grid interaction: tooltip + click-day filter + keyboard ====
/** Клетки графа активности: подсказка при наведении и фокусе (над клеткой, в пределах окна), нажатие — фильтр
 *  ленты по этому дню, клавиши — ход по клеткам и выбор дня */
function _bindGhInteractions(container) {
  const tip = container.querySelector("#avGhTip");
  const cells = container.querySelectorAll(".gh-cell[data-date]");
  if (!cells.length || !tip) return;

  const showTip = (cell) => {
    const label = cell.getAttribute("aria-label") || "";
    tip.textContent = label;
    tip.hidden = false;
    // Позиционируем над клеткой
    const r = cell.getBoundingClientRect();
    // Сначала показываем чтобы измерить ширину
    tip.style.visibility = "hidden";
    tip.style.top = "0px";
    tip.style.left = "0px";
    requestAnimationFrame(() => {
      const tr = tip.getBoundingClientRect();
      if (tip.hidden || !tip.isConnected) return;
      let top = r.top - tr.height - 8;
      let left = r.left + r.width / 2 - tr.width / 2;
      // Не даём вылезать за viewport
      left = Math.max(8, Math.min(window.innerWidth - tr.width - 8, left));
      if (top < 8) top = r.bottom + 8;
      tip.style.top = `${top}px`;
      tip.style.left = `${left}px`;
      tip.style.visibility = "";
    });
  };
  const hideTip = () => { if (tip) tip.hidden = true; };

  cells.forEach(c => {
    c.classList.toggle("active", c.dataset.date === container._dayFilter);
    c.setAttribute("aria-pressed", String(c.dataset.date === container._dayFilter));
    c.addEventListener("mouseenter", () => showTip(c));
    c.addEventListener("mouseleave", hideTip);
    c.addEventListener("focus", () => showTip(c));
    c.addEventListener("blur", hideTip);
    c.addEventListener("click", () => _activateDateFilter(container, c));
    c.addEventListener("keydown", (e) => _handleGhKey(container, e));
  });
  // Первая клетка — единственная в tab-order'е
  const first = [...cells].find(c => c.dataset.date === container._dayFilter) || cells[0];
  if (first) first.setAttribute("tabindex", "0");
}

/** Клавиатура на клетке графа или календаря: стрелки переносят фокус на соседний день (tabindex 0 —
 *  только у него), Enter и пробел ставят фильтр по этому дню, Escape снимает фильтр */
function _handleGhKey(container, e) {
  const el = e.target;
  if (!el.classList?.contains("gh-cell")) return;
  const col = Number(el.dataset.col);
  const row = Number(el.dataset.row);
  let nc = col, nr = row;
  if (e.key === "ArrowLeft")  nc--;
  else if (e.key === "ArrowRight") nc++;
  else if (e.key === "ArrowUp")   nr--;
  else if (e.key === "ArrowDown") nr++;
  else if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    _activateDateFilter(container, el);
    return;
  } else if (e.key === "Escape") {
    _clearDateFilter(container);
    return;
  } else {
    return;
  }
  e.preventDefault();
  const target = container.querySelector(
    `.gh-cell[data-col="${nc}"][data-row="${nr}"][data-date]`,
  );
  if (!target) return;
  container.querySelectorAll(".gh-cell").forEach(c => c.setAttribute("tabindex", "-1"));
  target.setAttribute("tabindex", "0");
  target.focus();
}

/** Фильтр ленты по дню клетки cell: отмечает её (active, aria-pressed, tabindex 0), показывает плашку
 *  «Показано: дата», прячет подсказку, открывает дневник (_openDiary) и перечитывает ленту */
function _activateDateFilter(container, cell) {
  const date = cell.dataset.date;
  container.querySelectorAll(".gh-cell[data-date]").forEach(c => {
    c.classList.remove("active");
    c.setAttribute("aria-pressed", String(c === cell));
    c.setAttribute("tabindex", c === cell ? "0" : "-1");
  });
  cell.classList.add("active");
  const filterBar = container.querySelector("#avDateFilter");
  const text = container.querySelector("#avDateFilterText");
  if (filterBar && text) {
    text.textContent = _ruDateLong(date);
    filterBar.hidden = false;
  }
  container._dayFilter = date;
  container.querySelector("#avGhTip").hidden = true;
  container._openDiary?.();
  _reloadRecent(container);
}

/** Снимает фильтр по дню: убирает отметку с клеток, прячет плашку #avDateFilter и перечитывает ленту */
function _clearDateFilter(container) {
  container.querySelectorAll(".gh-cell.active").forEach(c => {
    c.classList.remove("active");
    c.setAttribute("aria-pressed", "false");
  });
  const filterBar = container.querySelector("#avDateFilter");
  if (filterBar) filterBar.hidden = true;
  container._dayFilter = null;
  _reloadRecent(container);
}

// ==== recent list: filter pills + pagination + date-clear ====
/** Лента последних действий: кнопки фильтра по виду действия, «Показать ещё 10» и сброс фильтра по дню */
function _bindRecentList(container) {
  container.querySelectorAll(".act-filter-btn").forEach(b => {
    b.addEventListener("click", () => {
      if (b.classList.contains("is-active")) return;
      container.querySelectorAll(".act-filter-btn").forEach(x => {
        x.classList.toggle("is-active", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
      container._recentGroup = b.dataset.group;
      _reloadRecent(container);
    });
  });

  container.querySelector("#avActMore")?.addEventListener("click", () => _reloadRecent(container, true));
  container.querySelector("#avDateClear")?.addEventListener("click", () => {
    _clearDateFilter(container);
  });
}

/** Рисует ленту из container._recentItems и её состояния: загрузку (aria-busy), «Действий пока нет»,
 *  «Это вся активность», ошибку с «Повторить» и кнопку «Показать ещё 10»; битые постеры убирает */
function _paintRecent(container) {
  const recentBox = container.querySelector("#avActRecent");
  if (!recentBox) return;
  const items = container._recentItems || [];
  recentBox.innerHTML = _renderRecentGroups(items);
  recentBox.hidden = !items.length;
  recentBox.classList.toggle("is-loading", !!container._recentBusy);
  recentBox.setAttribute("aria-busy", String(!!container._recentBusy));
  recentBox.querySelectorAll("img").forEach(img => {
    img.addEventListener("error", () => img.remove(), { once: true });
  });
  container.querySelector("#avActRecentEmpty").hidden = !!items.length || !!container._recentBusy || !!container._recentError;
  container.querySelector("#avActEnd").hidden = !items.length || container._recentHasMore || !!container._recentError;
  container.querySelector(".act-recent-status").innerHTML = container._recentError
    ? 'Не удалось загрузить действия. <button type="button" class="ed-btn ed-btn--ghost ed-btn--sm act-retry">Повторить</button>' : "";
  container.querySelector(".act-retry")?.addEventListener("click", () => _reloadRecent(container, container._failedAppend));
  const moreBtn = container.querySelector("#avActMore");
  moreBtn.hidden = !items.length || !container._recentHasMore || !!container._recentError;
  moreBtn.disabled = !!container._recentBusy;
  moreBtn.textContent = container._recentBusy ? "Загружаем…" : "Показать ещё 10";
}

/** Грузит 10 действий через container._fetchRecent (в профиле — /profile/{handle}/activity/recent)
 *  с группой, днём и offset: append дописывает к ленте, иначе заменяет. Устаревший ответ отбрасывается,
 *  hidden — _hideActivity, сбой — ошибка с «Повторить»; дозагрузка во время загрузки не начинается */
async function _reloadRecent(container, append = false) {
  if (!container._fetchRecent || (append && container._recentBusy)) return;
  const seq = container._recentSeq = (container._recentSeq || 0) + 1;
  container._recentBusy = true;
  container._recentError = false;
  _paintRecent(container);
  const r = await container._fetchRecent({
    group: container._recentGroup,
    offset: append ? (container._recentItems || []).length : 0, limit: 10,
    date: container._dayFilter,
  }).catch(() => null);
  if (seq !== container._recentSeq || !container.isConnected) return;
  if (r?.hidden) { _hideActivity(container); return; }
  if (r && Array.isArray(r.items)) {
    container._recentItems = append ? [...container._recentItems, ...r.items] : r.items;
    container._recentHasMore = !!r.has_more;
  } else {
    container._recentError = true;
    container._failedAppend = append;
  }
  container._recentBusy = false;
  _paintRecent(container);
}

// ==== helpers ====
/** Текст для вставки в HTML: & < > " ' — сущностями; null и undefined — пустая строка */
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

// Для чата серии (js/chat/episode-chat.js): «5 минут назад» словами соцсети и окно EDDAS
export { _ago as ago, _openDialog as openDialog };
