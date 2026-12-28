/*
 * Страница «Списки»: вкладки по статусам, живые изменения и действия карточек.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson, esc } from "./context.js";
import { _pageHead } from "./ui.js";
import { _freshListCounts, _paintTabCounts, setLiveLists } from "./live-lists.js";
import {
  LIST_LABELS, LIST_ORDER_MYLISTS, _listsFetch, _listEmptyState, _listCardWithActions, _fitMenu, _syncCardMenus,
} from "./lists-common.js";
import { openGate } from "./gate.js";
import { store } from "./store.js";

/** Основной раздел «Списки» — вкладки по статусам, плюс отдельный таб «Любимые». */
export async function viewMyLists(activeStatus) {
  ctx.setActive("my-lists");
  if (!ctx.state.user) { openGate("lists"); ctx.nav("/login?next=/my/lists", { replace: true }); return; }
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
  setLiveLists({ root: document.querySelector("#avListGrid"), apply: (changes) => _applyListChanges(status, changes) });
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
    // Тайтл больше не в текущем списке: карточка уходит, пустой список получает пустое состояние. Счётчики вкладок —
    // числа сервера, не ±1: свой кадр «lists» о той же смене (_applyListChanges) тоже берёт их, и вместе не удвоят.
    wrap.classList.add("slide-out");
    setTimeout(async () => {
      wrap.remove();
      const box = document.querySelector("#avListGrid");
      if (box && !box.querySelector(".av-card-wrap")) box.innerHTML = _listEmptyState(currentStatus);
      const counts = await _freshListCounts();
      if (counts) _paintTabCounts(document.querySelector("#avListTabs"), counts);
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
