/*
 * Граф активности: недели и клетки, подписи месяцев, вид графа и календарь за 30 дней.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { calendarMonth, dayDate } from "./profile-activity.js";
import { esc } from "./context.js";
import {
  _bucketAbsolute, RU_MONTHS_SHORT, RU_WEEKDAYS_SUN_FIRST, _ruDateLong, _ruActionsWord, _renderGhLegend,
  _renderGhStreaks,
} from "./activity-format.js";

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

/** Граф активности как у GitHub: «N действий за период», подписи месяцев и дней недели (с Вс), клетки
 *  по неделям (--cols), легенда, серии дней и пустая подсказка #avGhTip */
export function _renderGhView(totals, days, periodDays) {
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
export function _renderCalendar(activity, month) {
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
