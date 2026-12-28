/*
 * Колокольчик Anime Social в шапке (АП-Л4): новое в соцсети — сообщения, уведомления, заявки в друзья. Числа приходят
 * кадром «counters» по живому соединению (js/shared/realtime.js → событие av:counters) и меняются без перезагрузки:
 * сервер берёт их из соцсети и шлёт только самому человеку (core/functions/social_counters.py). На кнопке — сумма:
 * 0 — без числа, больше 99 — «99+»; в меню у каждого пункта своё число, у нуля числа нет. Меню — как у аккаунта: Esc
 * и клик снаружи закрывают, Esc возвращает фокус на кнопку; пункты открывают разделы соцсети в новой вкладке. Шапку
 * рисует js/account.js: вошедшему — пустой #avSocialBell и mount, гостю — unmount(true).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

const ITEMS = [
  ["messages", "Сообщения", "fa-comment", "/dialogs"],
  ["notifications", "Уведомления", "fa-bell", "/notification"],
  ["friend_requests", "Заявки в друзья", "fa-user-plus", "/friends/requests"],
];

let counts = null;  // {messages, notifications, friend_requests}; null — первого кадра ещё не было
let root = null;
let cleanup = () => {};

/** Текст для разметки: & < > " ' — сущностями. */
function esc(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** Число для значка: больше 99 — «99+» */
export function shown(n) {
  return n > 99 ? "99+" : String(n);
}

/** Число из кадра: целое больше нуля, иначе 0. */
function count(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

/** Сумма новых по всем пунктам; кадра ещё не было — 0. */
export function total(state = counts) {
  return state ? ITEMS.reduce((sum, [key]) => sum + count(state[key]), 0) : 0;
}

/** Подпись кнопки для экранного диктора: «1 новое», «21 новое», но «2 новых», «11 новых», «0 новых» */
export function label(sum) {
  return `Anime Social: ${sum} ${sum % 10 === 1 && sum % 100 !== 11 ? "новое" : "новых"}`;
}

/** Числа на кнопке и в меню заново; колокольчика в шапке нет — ничего. */
function paint() {
  if (!root) return;
  const sum = total();
  const badge = root.querySelector(".app-bell__count");
  badge.textContent = sum ? shown(sum) : "";
  badge.hidden = !sum;
  root.querySelector(".app-bell__btn").setAttribute("aria-label", label(sum));
  for (const [key] of ITEMS) {
    const value = root.querySelector(`[data-bell="${key}"]`);
    const n = counts ? count(counts[key]) : 0;
    value.textContent = n ? shown(n) : "";
    value.hidden = !n;
  }
}

/** Разметка кнопки и меню; site — адрес соцсети без косой черты в конце. */
function markup(site) {
  const items = ITEMS.map(([key, text, icon, path]) => `
    <a class="ed-menu__item" role="menuitem" href="${esc(site + path)}" target="_blank" rel="noopener">
      <i class="fas ${icon}" aria-hidden="true"></i>${esc(text)}<span class="app-menu__value"><span class="ed-badge" data-bell="${key}" hidden></span></span>
    </a>`).join("");
  return `
    <button type="button" class="ed-iconbtn app-bell__btn" id="avBellBtn" aria-haspopup="menu" aria-expanded="false" aria-controls="avBellDrop" aria-label="${label(0)}">
      <i class="fas fa-bell" aria-hidden="true"></i>
      <span class="ed-badge ed-badge--alert app-bell__count" aria-hidden="true" hidden></span>
    </button>
    <div class="app-popover app-popover--menu app-bell__drop" id="avBellDrop" role="menu" aria-label="Anime Social">
      <div class="app-bell__head"><b>Anime Social</b><span>Новое в соцсети</span></div>
      <div class="ed-menu__divider" role="separator"></div>${items}
    </div>`;
}

/** Колокольчик в слот шапки; site — адрес сайта соцсети без косой черты в конце */
export function mount(slot, site) {
  unmount();
  if (!slot) return;
  root = slot;
  slot.innerHTML = markup(String(site || "").replace(/\/+$/, ""));
  const btn = slot.querySelector(".app-bell__btn");
  const drop = slot.querySelector(".app-bell__drop");
  const setOpen = (open) => {
    drop.classList.toggle("is-open", open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  };
  btn.addEventListener("click", () => setOpen(!drop.classList.contains("is-open")));
  drop.addEventListener("click", (e) => { if (e.target.closest("a[href]")) setOpen(false); });
  // Захват: кнопка аккаунта гасит всплытие своего клика, а меню колокольчика при её открытии должно закрыться
  const outside = (e) => { if (!slot.contains(e.target)) setOpen(false); };
  const escape = (e) => {
    if (e.key === "Escape" && drop.classList.contains("is-open")) {
      setOpen(false);
      btn.focus();
    }
  };
  document.addEventListener("click", outside, true);
  document.addEventListener("keydown", escape);
  cleanup = () => {
    document.removeEventListener("click", outside, true);
    document.removeEventListener("keydown", escape);
  };
  paint();
}

/** Убрать колокольчик; forget — вышел из аккаунта: числа прежнего человека больше не показывать */
export function unmount(forget = false) {
  cleanup();
  cleanup = () => {};
  if (root) root.innerHTML = "";
  root = null;
  if (forget) counts = null;
}

// Кадр «counters» приходит и до того, как шапка нарисована: числа помним и рисуем при mount. Кадр без чисел (все сессии
// человека получили отказ) — нули: колокольчик выглядит как до первого кадра
document.addEventListener("av:counters", (e) => {
  const frame = e.detail || {};
  counts = Object.fromEntries(ITEMS.map(([key]) => [key, count(frame[key])]));
  paint();
});
