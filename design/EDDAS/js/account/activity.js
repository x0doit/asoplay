/*
 * Активность в профиле: отрисовка блока, вид (граф или лента) и режим (обзор или дневник), загрузка
 * периода; renderActivityGraph — вход для профиля, refreshActivity — своя активность сменилась.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { esc } from "./context.js";
import { ACT_FILTER_GROUPS, _ruDateLong, _renderActPeriodTabs, _renderViewToggle } from "./activity-format.js";
import { _renderGhView, _renderCalendar } from "./activity-grid.js";
import { _hideActivity, _bindRecentList, _paintRecent, _reloadRecent } from "./activity-recent.js";
import { _bindGhInteractions } from "./activity-keys.js";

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
export function _switchActivityMode(container, mode, { preservePeriod = false } = {}) {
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

/** Своя активность сменилась (live-activity.js): один GET периода на экране — граф, числа и 10 последних действий.
 *  Кэш периодов сброшен до запроса: период, выбранный во время него, придёт свежим. Лента без фильтра до 10 записей
 *  берёт эти 10; раскрытая («Показать ещё») или с фильтром по виду или дню перечитывается своим запросом — столько же
 *  записей, новые сверху. Граф, сдвинутый от правого края, остаётся на месте. Новое действие (период, режим) отменяет
 *  ответ; сбой — на экране прежнее */
export async function refreshActivity(container) {
  const days = container._activity?.period_days;
  if (!days || !container._fetch) return;
  container._cache.clear();
  const seq = container._periodSeq = (container._periodSeq || 0) + 1;
  const fresh = await container._fetch(days).catch(() => null);
  if (seq !== container._periodSeq || !container.isConnected) return;
  if (fresh?.hidden) { _hideActivity(container); return; }
  if (fresh?.period_days !== days || !Array.isArray(fresh.days)) return;
  container._cache.set(days, fresh);
  const count = Math.max(10, (container._recentItems || []).length);
  const plain = count === 10 && container._recentGroup === "all" && !container._dayFilter;
  if (plain) {
    container._recentSeq = (container._recentSeq || 0) + 1;  // ждущий ответ ленты устарел
    Object.assign(container, { _recentBusy: false, _recentError: false, _recentItems: fresh.recent || [] });
    container._recentHasMore = container._recentItems.length >= 10;
  }
  const g = container.querySelector(".gh-scroll");
  _paintActivity(container, fresh, g && g.scrollWidth - g.clientWidth - g.scrollLeft > 1 ? g.scrollLeft : null);
  if (!plain) _reloadRecent(container, false, count);
}

/** Главная точка входа. fetchFn(days) → новые данные графа. */
export function renderActivityGraph(container, activity, fetchFn) {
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

/** Перерисовывает блок по activity: шапка с периодами и видом; в виде «График» — календарь (30 дней)
 *  или граф; ниже «История действий» с фильтрами. Месяц календаря — прежний, если есть в днях, иначе
 *  последний; вешает обработчики, рисует ленту и прокручивает граф к последним неделям (left — к прежнему месту) */
function _paintActivity(container, activity, left = null) {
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
  // When the year does not fit, open the scrolled graph at its latest weeks; a live re-read keeps a moved graph.
  const graph = container.querySelector(".gh-scroll");
  if (graph) graph.scrollLeft = left ?? graph.scrollWidth;
  _bindRecentList(container);
  _paintRecent(container);
}
