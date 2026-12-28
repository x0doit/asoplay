/*
 * Страницы «Избранное» и «Продолжить просмотр» (прежние /watching и /history роутер ведёт сюда).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson, esc } from "./context.js";
import { _plural, _pageHead, confirmWithCountdown } from "./ui.js";
import { TITLE_FORMS, _listCards, _listsFetch } from "./lists-common.js";
import { openGate } from "./gate.js";
import { store } from "./store.js";
import { watchMap } from "./watch-entry.js";

/** Страница «Избранное» (/my/favorites): загрузка, затем карточки из /account/lists?status=favorite
 *  и их число; русские названия и обложки — ctx.enrichWithShiki. Гостю — окно входа «favorites»
 *  и переход на /login?next=/my/favorites. Смены избранного потом — на месте (слушатель av:list-updated ниже). */
export async function viewMyFavorites() {
  ctx.setActive("my-favorites");
  if (!ctx.state.user) { openGate("favorites"); ctx.nav("/login?next=/my/favorites", { replace: true }); return; }
  ctx.outlet.innerHTML = `<div class="page-stack">${_pageHead("Избранное")}<div>${ctx.loadingBlock()}</div></div>`;
  const list = await _listsFetch("favorite");
  ctx.outlet.innerHTML = `
    <div class="page-stack" id="avFavPage">
      ${_pageHead("Избранное", _favCount(list.length))}
      <section class="ed-panel"><div class="ed-panel__body" id="avFavGrid">${_listCards(list)}</div></section>
    </div>`;
  // После рендера добавим русские названия и добьём обложки из Shikimori.
  const grid = document.querySelector("#avFavGrid .av-grid");
  if (grid && ctx.enrichWithShiki) ctx.enrichWithShiki(grid, list);
}

/** Страница «Продолжить просмотр»: state.watch заново из GET /account/history (сбой — прежний), затем плитки
 *  (_paintContinue); гостю — окно входа и /login. */
export async function viewMyContinue() {
  ctx.setActive("my-continue");
  if (!ctx.state.user) { openGate("watching"); ctx.nav("/login?next=/my/continue", { replace: true }); return; }

  // Всегда тянем свежий /account/history перед рендером. Локальный state.watch
  // заполняется только при бутстрапе страницы, и если пользователь в той же
  // сессии посмотрел что-то и вернулся сюда SPA-переходом — локальные данные
  // устарели. Бэкенд отдаёт только реальные точки продолжения: 5+ минут
  // просмотра или завершённые короткие серии, поэтому повторно фильтровать
  // порог здесь не нужно.
  try {
    ctx.state.watch = watchMap(await _fetchJson("/account/history"));
  } catch (_) { /* используем то что есть в state.watch, если сеть легла */ }
  _paintContinue();
}

/** Плитки «Продолжить просмотр» из state.watch, без запроса: тайтлы, досмотренные до последней серии, скрыты; порядок
 *  — по updated_at строки сервера, свежие сверху, как в ленте GET /account/history. Крестик — store.removeWatch и число
 *  в шапке по оставшимся плиткам, «Очистить весь список» — confirmWithCountdown и store.clearAllHistory */
function _paintContinue() {
  const isEpFinished = (v) => v.duration > 0
    && (v.time >= v.duration * 0.92 || v.time >= v.duration - 90);
  const nextEp = (v) => isEpFinished(v) ? v.ep + 1 : v.ep;

  // Убираем тайтлы, все серии которых уже досмотрены (total>0 и nextEp за пределами).
  const entries = Object.entries(ctx.state.watch)
    .map(([id, v]) => ({ mal_id: Number(id), ...v }))
    .filter(v => !(v.total > 0 && nextEp(v) > v.total))
    .sort((a, b) => (b.at || 0) - (a.at || 0));
  if (!entries.length) {
    ctx.outlet.innerHTML = `<div class="page-stack" id="avContinuePage">${_pageHead("Продолжить просмотр")}<section class="ed-panel">` + ctx.errorPage({
      title: "Пока нечего продолжать",
      message: "Посмотрите аниме хотя бы 5 минут или досмотрите короткую серию, и тайтл появится здесь с того же места.",
      action: { href: "/", label: "Выбрать аниме" },
      icon: "fas fa-clock-rotate-left",
    }) + `</section></div>`;
    return;
  }
  ctx.outlet.innerHTML = `
    <div class="page-stack" id="avContinuePage">
      ${_pageHead("Продолжить просмотр", `${entries.length} ${_plural(entries.length, TITLE_FORMS)}`,
        `<button type="button" class="ed-btn ed-btn--ghost continue-clear" id="avContinueClear" aria-label="Очистить весь список" title="Очистить весь список"><i class="fas fa-trash-can" aria-hidden="true"></i><span>Очистить весь список</span></button>`)}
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
    // Число в шапке — по оставшимся плиткам; не осталось ни одной — пустое состояние
    const left = g.querySelectorAll(".av-card-wrap").length;
    if (!left) { viewMyContinue(); return; }
    const sub = ctx.outlet.querySelector(".page-head__sub");
    if (sub) sub.textContent = `${left} ${_plural(left, TITLE_FORMS)}`;
  });

  // Clear-all with countdown-confirm: слова — владельца (20.04)
  document.querySelector("#avContinueClear")?.addEventListener("click", () => {
    confirmWithCountdown({
      title: "Вы уверены, что хотите очистить список продолжения просмотра?",
      body: "Это действие невозможно отменить!",
      countdownSec: 5,
      yesLabel: "Да",
      noLabel: "Отмена",
      onConfirm: async () => {
        const r = await store.clearAllHistory();
        viewMyContinue();
        return r;
      },
    });
  });
}

// Свой прогресс сменился в другой вкладке или перечитан после обрыва связи (account/live-personal.js): открытая
// страница — заново из state.watch, без запроса
document.addEventListener("av:personal-updated", (e) => {
  const shown = document.querySelector("#avContinuePage");
  if (shown && ["watch", "watch_cleared", "all"].includes(e.detail?.what)) _paintContinue();
});

/** Число тайтлов в шапке «Избранного»; ноль — пусто */
const _favCount = (n) => n ? `${n} ${_plural(n, TITLE_FORMS)}` : "";

// Запись тайтла сменилась (кадр «lists» из любой вкладки, и из этой): открытое «Избранное» — по store, без запроса.
// В избранном — карточка встаёт первой: запись обновилась последней, а GET /account/lists?status=favorite отдаёт
// свежие сверху (updated_at); нет — уходит. Новой карточке русское название и обложку даёт ctx.enrichWithShiki
window.addEventListener("av:list-updated", (e) => {
  const page = document.querySelector("#avFavPage"), box = page?.querySelector("#avFavGrid");
  const mal = Number(e.detail?.mal_id || 0);
  if (!box || !mal) return;
  const v = ctx.state.lists?.[String(mal)], card = box.querySelector(`.av-card[data-mal="${mal}"]`);
  if (!v?.is_favorite) card?.remove();
  else {
    if (!box.querySelector(".av-grid")) box.innerHTML = `<div class="ed-grid av-grid"></div>`;
    const grid = box.querySelector(".av-grid"), item = { mal_id: mal, title: v.title, poster_url: v.cover };
    const made = document.createElement("div");
    if (!card) made.innerHTML = _listCards([item]);
    grid.prepend(card || made.querySelector(".av-card"));
    if (!card && ctx.enrichWithShiki) ctx.enrichWithShiki(grid, [item]);
  }
  const n = box.querySelectorAll(".av-card").length;
  if (!n) box.innerHTML = _listCards([]);
  page.querySelector(".page-head").outerHTML = _pageHead("Избранное", _favCount(n));
});
