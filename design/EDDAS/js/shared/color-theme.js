/*
 * Цветовая тема сайта: тёмная, светлая или как в системе — тот же ключ as-theme и те же значения, что у
 * переключателя AnimeSocial. Выбор хранится явно, «как в системе» тоже (system): так он отличается от «ещё не
 * выбирал», а не выбирал — тёмная, как и при закрытом хранилище. Действующая тема — атрибут data-theme у <html>
 * (у system его нет, решает media), цвет панели браузера идёт за ней; подписи [data-theme-label] и событие av:theme —
 * для меню. Тема оформления design/EDDAS — другое.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

const THEME_KEY = "as-theme";  // the same key and values as AnimeSocial's theme switch
const THEME_LABELS = { system: "Как в системе", light: "Светлая", dark: "Тёмная" };
const THEME_COLORS = { light: "#ffffff", dark: "#1b2532" };
const DEFAULT_THEME = "dark";  // nothing chosen yet, an unknown value or closed storage
// Own keys only: "toString", "constructor" or "__proto__" in as-theme are unknown values, not themes.
const known = theme => Object.prototype.hasOwnProperty.call(THEME_LABELS, theme);

/** Выбранная тема из браузера (as-theme): light, dark или system; нет ключа, чужое значение или хранилище
 *  закрыто — тёмная. */
export function getTheme() {
  let theme = null;
  try { theme = localStorage.getItem(THEME_KEY); } catch (_) {}
  return known(theme) ? theme : DEFAULT_THEME;
}

/** Показать тему theme, ничего не запоминая (так её включает запуск страницы): light и dark — атрибут data-theme и
 *  обе meta theme-color по ней; system — без атрибута, каждая meta по своему media; следом подписи
 *  [data-theme-label] и событие av:theme. */
export function showTheme(theme) {
  if (!known(theme)) theme = DEFAULT_THEME;
  const root = document.documentElement;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
  // The browser bar follows the forced theme; with "system" each meta keeps its media query.
  document.querySelectorAll('meta[name="theme-color"]').forEach(meta => {
    const own = meta.media.includes("dark") ? "dark" : "light";
    meta.content = THEME_COLORS[THEME_COLORS[theme] ? theme : own];
  });
  document.querySelectorAll("[data-theme-label]").forEach(el => { el.textContent = THEME_LABELS[theme]; });
  document.dispatchEvent(new CustomEvent("av:theme", { detail: theme }));
}

/** Выбор зрителя: запомнить тему theme (light, dark, system — явно; иное — тёмная) и показать её. */
export function applyTheme(theme) {
  if (!known(theme)) theme = DEFAULT_THEME;
  try { localStorage.setItem(THEME_KEY, theme); } catch (_) {}
  showTheme(theme);
}

/** Подпись темы для меню; неизвестная — «Тёмная». */
export function themeLabel(theme) {
  return THEME_LABELS[known(theme) ? theme : DEFAULT_THEME];
}

/** Labels rendered after the shell (the account menu) pick up the current theme. */
export function syncThemeLabels() {
  document.querySelectorAll("[data-theme-label]").forEach(el => { el.textContent = THEME_LABELS[getTheme()]; });
}

/** Следующая тема по кругу: тёмная → светлая → как в системе → тёмная (кнопка [data-theme-cycle] каркаса); с тёмного
 *  сайта первый щелчок даёт заметную смену. */
export function cycleTheme() {
  const order = ["dark", "light", "system"];
  applyTheme(order[(order.indexOf(getTheme()) + 1) % order.length]);
}
