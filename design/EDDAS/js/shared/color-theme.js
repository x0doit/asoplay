/*
 * Цветовая тема сайта: светлая, тёмная или как в системе — тот же ключ as-theme и те же значения, что у
 * переключателя AnimeSocial. Выбранная тема — атрибут data-theme у <html>, цвет панели браузера идёт за ней;
 * подписи [data-theme-label] и событие av:theme — для меню. Тема оформления design/EDDAS — другое.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

const THEME_KEY = "as-theme";  // the same key and values as AnimeSocial's theme switch
const THEME_LABELS = { system: "Как в системе", light: "Светлая", dark: "Тёмная" };
const THEME_COLORS = { light: "#ffffff", dark: "#1b2532" };

/** Выбранная тема из браузера (as-theme): light, dark или system; чужое значение — system. */
export function getTheme() {
  let theme = "system";
  try { theme = localStorage.getItem(THEME_KEY) || "system"; } catch (_) {}
  return THEME_LABELS[theme] ? theme : "system";
}

/** Включить и запомнить тему theme (light, dark; иное — как в системе); следом — цвет панели браузера,
 *  подписи [data-theme-label] и событие av:theme. */
export function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") root.setAttribute("data-theme", theme);
  else root.removeAttribute("data-theme");
  try {
    if (theme === "light" || theme === "dark") localStorage.setItem(THEME_KEY, theme);
    else localStorage.removeItem(THEME_KEY);
  } catch (_) {}
  // The browser bar follows the forced theme; with "system" each meta keeps its media query.
  document.querySelectorAll('meta[name="theme-color"]').forEach(meta => {
    const own = meta.media.includes("dark") ? "dark" : "light";
    meta.content = THEME_COLORS[THEME_COLORS[theme] ? theme : own];
  });
  document.querySelectorAll("[data-theme-label]").forEach(el => { el.textContent = THEME_LABELS[getTheme()]; });
  document.dispatchEvent(new CustomEvent("av:theme", { detail: getTheme() }));
}

/** Подпись темы для меню; неизвестная — «Как в системе». */
export function themeLabel(theme) {
  return THEME_LABELS[theme] || THEME_LABELS.system;
}

/** Labels rendered after the shell (the account menu) pick up the current theme. */
export function syncThemeLabels() {
  document.querySelectorAll("[data-theme-label]").forEach(el => { el.textContent = THEME_LABELS[getTheme()]; });
}

/** Следующая тема по кругу: как в системе → светлая → тёмная (кнопка [data-theme-cycle] каркаса). */
export function cycleTheme() {
  const order = ["system", "light", "dark"];
  applyTheme(order[(order.indexOf(getTheme()) + 1) % order.length]);
}
