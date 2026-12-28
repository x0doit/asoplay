/*
 * Подписи и разметка графа активности: периоды, виды действий и фильтры, месяцы и дни недели, даты
 * словами, вкладки периода, переключатель вида, легенда и серии дней.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { dayDate } from "./profile-activity.js";

const ACT_PERIODS = [30, 90, 180, 365];

export const KIND_RU = {
  watch_start: "Начал просмотр",
  watch_continue: "Продолжил просмотр",
  list_add: "Добавил в список",
  list_move: "Перенёс между списками",
  list_remove: "Убрал из списка",
  favorite: "Добавил в избранное",
  unfavorite: "Убрал из избранного",
  rate: "Оценил аниме",
  unrate: "Убрал оценку",
  complete: "Завершил",
};

export const ACT_FILTER_GROUPS = [
  { key: "all",        label: "Все" },
  { key: "watch",      label: "Просмотр" },
  { key: "lists",      label: "Списки" },
  { key: "favorites",  label: "Избранное" },
  { key: "rate",       label: "Оценки" },
];

/** Абсолютные пороги (как у GitHub) — интенсивность не пляшет по относительной
 *  шкале от максимума в периоде. 10+ действий за день = всегда самый насыщенный. */
export function _bucketAbsolute(n) {
  if (!n) return 0;
  if (n >= 10) return 4;
  if (n >= 7)  return 3;
  if (n >= 4)  return 2;
  return 1;
}

export const RU_MONTHS_SHORT = [
  "Янв", "Фев", "Мар", "Апр", "Май", "Июн",
  "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек",
];
export const RU_WEEKDAYS_SUN_FIRST = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

/** Дата дня API («YYYY-MM-DD») по-русски полностью, по UTC: «5 ноября 2026 г.» */
export function _ruDateLong(isoDate) {
  return dayDate(isoDate).toLocaleDateString("ru-RU", {
    day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  });
}
/** Слово «действие» в форме для числа n: «действие», «действия» или «действий» */
export function _ruActionsWord(n) {
  const abs = Math.abs(n);
  const mod10 = abs % 10, mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return "действие";
  if ([2, 3, 4].includes(mod10) && ![12, 13, 14].includes(mod100)) return "действия";
  return "действий";
}
/** Подпись клетки дня: «19 апреля 2026, 7 действий» — дата без «г.», как в образце владельца (21.04) */
export function _ruDayActions(isoDate, n) {
  return `${_ruDateLong(isoDate).replace(/\s*г\.$/, "")}, ${n} ${_ruActionsWord(n)}`;
}

/** Кнопки периода из ACT_PERIODS («30 дней» … «365 дней») с data-days; у current — is-active и aria-pressed */
export function _renderActPeriodTabs(current) {
  return ACT_PERIODS.map(d => {
    const cls = d === current ? "ed-tabs__item act-period is-active" : "ed-tabs__item act-period";
    return `<button type="button" class="${cls}" data-days="${d}" aria-pressed="${d === current}">${d} дней</button>`;
  }).join("");
}

/** Легенда графа «меньше … больше» из клеток пяти уровней gh-b0…gh-b4; скрыта от экранных чтецов */
export function _renderGhLegend() {
  return `
    <div class="gh-legend" aria-hidden="true">
      <span class="gh-legend-txt">меньше</span>
      <span class="gh-cell gh-b0"></span>
      <span class="gh-cell gh-b1"></span>
      <span class="gh-cell gh-b2"></span>
      <span class="gh-cell gh-b3"></span>
      <span class="gh-cell gh-b4"></span>
      <span class="gh-legend-txt">больше</span>
    </div>`;
}

/** Серии дней: «Сейчас подряд» (totals.streak_current) и «Лучшая серия за период» (streak_best) */
export function _renderGhStreaks(totals) {
  const cur = totals?.streak_current || 0;
  const best = totals?.streak_best || 0;
  const dayWord = n => n % 10 === 1 && n % 100 !== 11 ? "день" :
    ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "дня" : "дней");
  const curWord = dayWord(cur), bestWord = dayWord(best);
  return `
    <div class="gh-streaks">
      <div class="gh-streak">
        <i class="fas fa-fire" aria-hidden="true"></i>
        <span>Сейчас подряд: <b>${cur} ${curWord}</b></span>
      </div>
      <div class="gh-streak">
        <i class="fas fa-trophy" aria-hidden="true"></i>
        <span>Лучшая серия за период: <b>${best} ${bestWord}</b></span>
      </div>
    </div>`;
}

/** Кнопки вида активности «График» (grid) и «Лента» (list); у текущего — is-active, aria-pressed */
export function _renderViewToggle(view) {
  return `
    <div class="ed-tabs gh-view-toggle" role="group" aria-label="Вид активности">
      <button type="button" class="ed-tabs__item gh-view-btn${view === "grid" ? " is-active" : ""}"
              data-view="grid" aria-pressed="${view === "grid"}">График</button>
      <button type="button" class="ed-tabs__item gh-view-btn${view === "list" ? " is-active" : ""}"
              data-view="list" aria-pressed="${view === "list"}">Лента</button>
    </div>`;
}
