/*
 * Каркас сайта: лист «Ещё», поиск в шапке, текущий раздел и ряды, которые листаются вбок. Разметка и поведение —
 * как в каркасе EDDAS у AnimeSocial (index.tpl, core.js). Тема — js/shared/color-theme.js, лист снизу —
 * js/shared/sheet-drag.js.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { cycleTheme, getTheme, showTheme } from "./color-theme.js";
import { SheetDrag } from "./sheet-drag.js";

/** Marks every link of a section (side menu, tab bar, sheet) as current. */
export function setActiveSection(view) {
  document.documentElement.dataset.view = view || "";
  document.querySelectorAll("[data-nav]").forEach(el => {
    const active = !!view && el.dataset.nav === view;
    el.classList.toggle("is-active", active);
    if (el.tagName === "A") {
      if (active) el.setAttribute("aria-current", "page");
      else el.removeAttribute("aria-current");
    }
  });
}

/** Текущий раздел страницы (data-view у <html>); нет — пусто. */
export function activeSection() {
  return document.documentElement.dataset.view || "";
}

// Rows wider than their column (seasons, tabs, the activity graph, home rows on a phone, friends on a title)
// scroll sideways. A finger swipes them; a mouse gets the same: the wheel moves the row while it has room to
// move, and the row can be dragged. A drag that ends on a link does not open it.
const STRIPS = ".seasons-bar, .tabs-scroll, .gh-scroll, .home-grid, .title-friends__list";

/** Ряд вокруг target, если он шире своей колонки; иначе null. */
function scrollableStrip(target) {
  const strip = target?.closest?.(STRIPS);
  return strip && strip.scrollWidth > strip.clientWidth + 1 ? strip : null;
}

/** Колесо и перетаскивание мышью для рядов вбок (STRIPS); перетаскивание, кончившееся на ссылке, её не открывает. */
function setupStripScrolling() {
  document.addEventListener("wheel", (e) => {
    if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    const strip = scrollableStrip(e.target);
    if (!strip) return;
    const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * strip.clientWidth : e.deltaY;
    const max = strip.scrollWidth - strip.clientWidth;
    const next = Math.max(0, Math.min(max, strip.scrollLeft + step));
    // At either end the wheel goes back to scrolling the page.
    if (Math.abs(next - strip.scrollLeft) < 1) return;
    e.preventDefault();
    strip.scrollLeft = next;
  }, { passive: false });

  let drag = null;
  let swallowClick = false;
  document.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    const strip = scrollableStrip(e.target);
    if (strip) drag = { strip, x: e.clientX, left: strip.scrollLeft, moved: false };
  });
  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 6) return;
    drag.moved = true;
    drag.strip.classList.add("is-strip-dragging");
    drag.strip.scrollLeft = drag.left - dx;
  });
  const endDrag = () => {
    if (!drag) return;
    if (drag.moved) {
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 0);
    }
    drag.strip.classList.remove("is-strip-dragging");
    drag = null;
  };
  document.addEventListener("pointerup", endDrag);
  document.addEventListener("pointercancel", endDrag);
  // Links and images inside a row would otherwise start the browser's own drag-and-drop.
  document.addEventListener("dragstart", (e) => { if (scrollableStrip(e.target)) e.preventDefault(); });
  document.addEventListener("click", (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

/** Оживить каркас: лист «Ещё», поиск в шапке (nav(url) — переход), Esc, переключатель темы, ряды вбок.
 *  Возвращает, что делать при смене страницы: закрыть лист и поиск, показать в поиске запрос открытого каталога. */
export function setupNavigation({ nav } = {}) {
  setupStripScrolling();
  const sheet = document.querySelector("#appSheet");
  const panel = sheet?.querySelector(".app-sheet__panel");
  const search = document.querySelector("#appSearch");
  const searchInput = document.querySelector("#appSearchInput");
  const searchToggle = document.querySelector("#appSearchToggle");
  let sheetReturn = null;
  let previousOverflow = "";

  const openers = () => document.querySelectorAll("[data-sheet-open]");
  const closeSheet = (restoreFocus = true) => {
    if (!sheet?.classList.contains("is-open")) return;
    // Focus leaves the sheet before aria-hidden: Chrome refuses aria-hidden on an ancestor of the focused element.
    if (sheet.contains(document.activeElement)) {
      const back = restoreFocus && sheetReturn?.isConnected && sheetReturn.getClientRects().length ? sheetReturn : null;
      if (back) back.focus({ preventScroll: true });
      else document.activeElement.blur();
    }
    sheet.classList.remove("is-open");
    sheet.setAttribute("aria-hidden", "true");
    openers().forEach(b => b.setAttribute("aria-expanded", "false"));
    document.body.style.overflow = previousOverflow;
  };
  const openSheet = (opener) => {
    if (!sheet || sheet.classList.contains("is-open")) return;
    sheetReturn = opener || document.activeElement;
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    sheet.classList.add("is-open");
    sheet.setAttribute("aria-hidden", "false");
    openers().forEach(b => b.setAttribute("aria-expanded", "true"));
    panel.scrollTop = 0;
    panel.querySelector(".ed-menu__item")?.focus({ preventScroll: true });
  };

  document.addEventListener("click", (e) => {
    const opener = e.target.closest("[data-sheet-open]");
    if (opener) { openSheet(opener); return; }
    if (e.target.closest("[data-sheet-close]")) { closeSheet(); return; }
    if (sheet?.contains(e.target) && e.target.closest("a[href]")) closeSheet(false);
    const themeButton = e.target.closest("[data-theme-cycle]");
    if (themeButton) cycleTheme();
  });
  if (panel) SheetDrag.bind(panel, { scrim: sheet.querySelector(".app-sheet__scrim"), scroll: ".app-sheet__panel", close: () => closeSheet() });

  const closeSearch = () => {
    if (!search?.classList.contains("is-open")) return;
    search.classList.remove("is-open");
    searchToggle?.setAttribute("aria-expanded", "false");
  };
  searchToggle?.addEventListener("click", () => {
    const open = !search.classList.contains("is-open");
    search.classList.toggle("is-open", open);
    searchToggle.setAttribute("aria-expanded", String(open));
    if (open) searchInput.focus();
  });
  search?.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = searchInput.value.trim();
    searchInput.blur();
    closeSearch();
    nav?.(q ? `/catalog?q=${encodeURIComponent(q)}` : "/catalog");
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (sheet?.classList.contains("is-open")) { e.preventDefault(); closeSheet(); }
    else if (search?.classList.contains("is-open") && search.contains(document.activeElement)) { closeSearch(); searchToggle?.focus(); }
  });

  // The header search shows the query of the catalog page that is open.
  const syncSearch = () => {
    if (!searchInput || document.activeElement === searchInput) return;
    searchInput.value = location.pathname === "/catalog" || location.pathname === "/search"
      ? new URLSearchParams(location.search).get("q") || "" : "";
  };

  showTheme(getTheme());  // запуск только показывает выбор, ничего не записывая
  return () => {
    closeSheet(false);
    closeSearch();
    syncSearch();
  };
}
