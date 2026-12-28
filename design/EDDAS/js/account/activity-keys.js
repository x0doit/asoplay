/*
 * Граф активности с мыши и клавиатуры: подсказка над клеткой, выбор дня, ход по клеткам.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { _activateDateFilter, _clearDateFilter } from "./activity-recent.js";

/** Клетки графа активности: подсказка при наведении и фокусе (над клеткой, в пределах окна), нажатие — фильтр
 *  ленты по этому дню, клавиши — ход по клеткам и выбор дня */
export function _bindGhInteractions(container) {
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
      // Не за видимую ширину: прямоугольник корня — без жёлоба полосы прокрутки (у html нет полей и ширины)
      left = Math.max(8, Math.min(document.documentElement.getBoundingClientRect().width - tr.width - 8, left));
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
