/*
 * Решения из раздела «AsoPlay» панели Anime Social для всего сайта (core/functions/site_settings.py):
 * плашка-объявление, тайтлы, скрытые по жалобе правообладателя, тайтлы 18+, закреплённые в карусели главной,
 * способы входа, порядок источников видео и виды плеера (players: {вид: on | off | off_manual} — выключенные в панели
 * и автоматом самопроверки, core/functions/selfcheck). Приходят вместе с состоянием сервера — при загрузке (/health)
 * и по живому соединению (av:status), — так что правка из панели видна сразу. Изменение — событие av:site {changed}.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

const state = {
  notice: null,
  hidden: new Set(),
  adult: new Set(),
  pinned: [],
  login: { social: true, password: true },
  sources: [],
  players: {},
};

const NOTICE_KEY = "av_notice_dismissed";
let noticeTimer = null;

const ids = list => (Array.isArray(list) ? list.filter(Number.isInteger) : []);
const sameSet = (a, b) => a.size === b.size && [...a].every(x => b.has(x));

/** Принять решения панели из состояния сервера: чего нет в кадре, остаётся прежним; что изменилось — плашка
 *  перерисовывается и приходит событие av:site {changed}. */
export function apply(site) {
  if (!site || typeof site !== "object") return;
  const changed = new Set();
  if ("notice" in site) {
    const notice = site.notice?.text ? { text: String(site.notice.text), until: site.notice.until || null } : null;
    if (JSON.stringify(notice) !== JSON.stringify(state.notice)) { state.notice = notice; changed.add("notice"); }
  }
  for (const key of ["hidden", "adult"]) {
    if (!Array.isArray(site[key])) continue;
    const next = new Set(ids(site[key]));
    if (!sameSet(next, state[key])) { state[key] = next; changed.add(key); }
  }
  if (Array.isArray(site.pinned) && ids(site.pinned).join() !== state.pinned.join()) {
    state.pinned = ids(site.pinned);
    changed.add("pinned");
  }
  if (site.login && typeof site.login === "object") {
    const login = { social: site.login.social !== false, password: site.login.password !== false };
    if (login.social !== state.login.social || login.password !== state.login.password) { state.login = login; changed.add("login"); }
  }
  if (Array.isArray(site.sources)) {
    const sources = site.sources.filter(s => typeof s === "string");
    if (sources.join() !== state.sources.join()) { state.sources = sources; changed.add("sources"); }
  }
  if (site.players && typeof site.players === "object" && !Array.isArray(site.players)) {
    const players = Object.fromEntries(Object.entries(site.players).filter(([, v]) => typeof v === "string"));
    if (JSON.stringify(players) !== JSON.stringify(state.players)) { state.players = players; changed.add("players"); }
  }
  if (!changed.size) return;
  if (changed.has("notice")) renderNotice();
  document.dispatchEvent(new CustomEvent("av:site", { detail: { changed } }));
}

export const isHidden = id => state.hidden.has(Number(id));
export const isAdult = id => state.adult.has(Number(id));
// Скрытые сейчас — копией: живые сетки по прошлой видят, что скрытие сняли (js/app/live-grids.js)
export const hiddenIds = () => new Set(state.hidden);
// Закреплённые для карусели: скрытые и 18+ туда не попадают
export const pinned = () => state.pinned.filter(id => !state.hidden.has(id) && !state.adult.has(id));
export const login = () => ({ ...state.login });
export const sourceOrder = () => [...state.sources];
/** Виды плеера для страницы: {вид: on | off | off_manual}; вида нет в кадре — он не выключен */
export const players = () => ({ ...state.players });

/** list без скрытых тайтлов (по полю key); скрытых нет — тот же list. */
export function visible(list, key = "mal_id") {
  return state.hidden.size ? (list || []).filter(x => !state.hidden.has(Number(x?.[key]))) : list;
}

// ---------- плашка ----------
const noticeKey = n => `${n.text}|${n.until || ""}`;

/** Человек скрыл именно это объявление (тот же текст и срок) — в этом браузере. */
function noticeDismissed(n) {
  try { return localStorage.getItem(NOTICE_KEY) === noticeKey(n); } catch { return false; }
}

/**
 * Сайт обновился, а вкладка открыта до выпуска: ленивый модуль не загрузился. Просим перезагрузить страницу — в той
 * же плашке, что и объявление; сами не перезагружаем: человек может смотреть серию.
 */
export function askReload() {
  const box = document.getElementById("avNotice");
  // Без сети import() падает и без всякого выпуска — тогда «обновился» не пишем
  if (!box || navigator.onLine === false) return;
  clearTimeout(noticeTimer);
  box.innerHTML = `
    <div class="ed-note site-notice__note" role="status">
      <i class="fas fa-rotate" aria-hidden="true"></i>
      <div class="site-notice__text">AsoPlay обновился — перезагрузите страницу</div>
      <button type="button" class="ed-btn ed-btn--primary ed-btn--sm" data-reload>Перезагрузить</button>
      <button type="button" class="ed-iconbtn site-notice__close" aria-label="Скрыть" title="Скрыть"><i class="fas fa-xmark" aria-hidden="true"></i></button>
    </div>`;
  box.querySelector("[data-reload]").addEventListener("click", () => location.reload());
  box.querySelector(".site-notice__close").addEventListener("click", () => { box.hidden = true; });
  box.hidden = false;
}

/** Плашка над страницей: объявления нет, срок вышел или его скрыли — плашки нет; объявление со сроком уйдёт само. */
export function renderNotice() {
  const box = document.getElementById("avNotice");
  if (!box) return;
  clearTimeout(noticeTimer);
  const n = state.notice;
  if (!n || (n.until && n.until * 1000 <= Date.now()) || noticeDismissed(n)) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.innerHTML = `
    <div class="ed-note site-notice__note" role="status">
      <i class="fas fa-bullhorn" aria-hidden="true"></i>
      <div class="site-notice__text"></div>
      <button type="button" class="ed-iconbtn site-notice__close" aria-label="Скрыть объявление" title="Скрыть"><i class="fas fa-xmark" aria-hidden="true"></i></button>
    </div>`;
  box.querySelector(".site-notice__text").textContent = n.text;
  box.querySelector(".site-notice__close").addEventListener("click", () => {
    try { localStorage.setItem(NOTICE_KEY, noticeKey(n)); } catch { /* скроем до перезагрузки */ }
    box.hidden = true;
  });
  box.hidden = false;
  if (n.until) noticeTimer = setTimeout(renderNotice, Math.min(n.until * 1000 - Date.now() + 500, 2 ** 31 - 1));
}
