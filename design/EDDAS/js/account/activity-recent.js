/*
 * Лента последних действий под графом: группы, скрытие по приватности, подгрузка, фильтр по дню и
 * его сброс.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { groupActivity } from "./profile-activity.js";
import { esc } from "./context.js";
import { _privacyGate } from "./ui.js";
import { KIND_RU, _ruDateLong } from "./activity-format.js";

/** HTML ленты «История действий»: подряд идущие действия дня по одному тайтлу — группа (groupActivity);
 *  над новым днём — дата, у группы постер, ссылка /anime/{mal}/, «Серия N», время (UTC) и действия */
function _renderRecentGroups(items) {
  let previousDay = null;
  return groupActivity(items).map(group => {
    const heading = group.day !== previousDay && group.day
      ? `<div class="act-day-heading">${esc(_ruDateLong(group.day))}</div>` : "";
    previousDay = group.day;
    const title = group.title || (group.mal_id ? `Аниме #${group.mal_id}` : "Активность");
    const href = Number(group.mal_id) > 0 ? `/anime/${Number(group.mal_id)}/` : "";
    const poster = /^(https?:\/\/|\/(?!\/))/i.test(group.poster_url || "") ? group.poster_url : "";
    const episode = group.episodes.length === 1 ? group.episodes[0] : null;
    const art = `<span class="act-poster" aria-hidden="true"><span>${esc(Array.from(title)[0] || "")}</span>${poster ? `<img src="${esc(poster)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : ""}</span>`;
    return `<li class="act-entry">${heading}<article class="act-session">
      ${href ? `<a href="${href}" tabindex="-1" aria-hidden="true">${art}</a>` : art}
      <div class="act-session-body"><h3>${href ? `<a href="${href}">${esc(title)}</a>` : esc(title)}</h3>
        ${episode ? `<div class="act-episode">Серия ${esc(episode)}</div>` : ""}
        <ol class="act-events">${group.events.map(event => `<li>
          <time datetime="${esc(event.at || "")}" title="Время UTC">${esc((event.at || "").slice(11, 16))}</time>
          <span>${esc(KIND_RU[event.kind] || event.kind)}${!episode && event.episode_num ? `, серия ${esc(event.episode_num)}` : ""}</span></li>`).join("")}</ol>
      </div></article></li>`;
  }).join("");
}

/** Активность скрыли: отменяет ждущие запросы периода и ленты, чистит кэш и данные контейнера, а блок
 *  заменяет заметкой «Активность скрыта настройками приватности.» */
export function _hideActivity(container) {
  container._recentSeq = (container._recentSeq || 0) + 1;
  container._periodSeq = (container._periodSeq || 0) + 1;
  container._cache.clear();
  container._recentItems = [];
  container._activity = null;
  container.innerHTML = `<div class="ed-panel__body">${_privacyGate("Активность скрыта настройками приватности.", "profile-activity-gate")}</div>`;
}

/** Фильтр ленты по дню клетки cell: отмечает её (active, aria-pressed, tabindex 0), показывает плашку
 *  «Показано: дата», прячет подсказку, открывает дневник (_openDiary) и перечитывает ленту */
export function _activateDateFilter(container, cell) {
  const date = cell.dataset.date;
  container.querySelectorAll(".gh-cell[data-date]").forEach(c => {
    c.classList.remove("active");
    c.setAttribute("aria-pressed", String(c === cell));
    c.setAttribute("tabindex", c === cell ? "0" : "-1");
  });
  cell.classList.add("active");
  const filterBar = container.querySelector("#avDateFilter");
  const text = container.querySelector("#avDateFilterText");
  if (filterBar && text) {
    text.textContent = _ruDateLong(date);
    filterBar.hidden = false;
  }
  container._dayFilter = date;
  container.querySelector("#avGhTip").hidden = true;
  container._openDiary?.();
  _reloadRecent(container);
}

/** Снимает фильтр по дню: убирает отметку с клеток, прячет плашку #avDateFilter и перечитывает ленту */
export function _clearDateFilter(container) {
  container.querySelectorAll(".gh-cell.active").forEach(c => {
    c.classList.remove("active");
    c.setAttribute("aria-pressed", "false");
  });
  const filterBar = container.querySelector("#avDateFilter");
  if (filterBar) filterBar.hidden = true;
  container._dayFilter = null;
  _reloadRecent(container);
}

/** Лента последних действий: кнопки фильтра по виду действия, «Показать ещё 10» и сброс фильтра по дню */
export function _bindRecentList(container) {
  container.querySelectorAll(".act-filter-btn").forEach(b => {
    b.addEventListener("click", () => {
      if (b.classList.contains("is-active")) return;
      container.querySelectorAll(".act-filter-btn").forEach(x => {
        x.classList.toggle("is-active", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
      container._recentGroup = b.dataset.group;
      _reloadRecent(container);
    });
  });

  container.querySelector("#avActMore")?.addEventListener("click", () => _reloadRecent(container, true));
  container.querySelector("#avDateClear")?.addEventListener("click", () => {
    _clearDateFilter(container);
  });
}

/** Рисует ленту из container._recentItems и её состояния: загрузку (aria-busy), «Действий пока нет»,
 *  «Это вся активность», ошибку с «Повторить» и кнопку «Показать ещё 10»; битые постеры убирает */
export function _paintRecent(container) {
  const recentBox = container.querySelector("#avActRecent");
  if (!recentBox) return;
  const items = container._recentItems || [];
  recentBox.innerHTML = _renderRecentGroups(items);
  recentBox.hidden = !items.length;
  recentBox.classList.toggle("is-loading", !!container._recentBusy);
  recentBox.setAttribute("aria-busy", String(!!container._recentBusy));
  recentBox.querySelectorAll("img").forEach(img => {
    img.addEventListener("error", () => img.remove(), { once: true });
  });
  container.querySelector("#avActRecentEmpty").hidden = !!items.length || !!container._recentBusy || !!container._recentError;
  container.querySelector("#avActEnd").hidden = !items.length || container._recentHasMore || !!container._recentError;
  container.querySelector(".act-recent-status").innerHTML = container._recentError
    ? 'Не удалось загрузить действия. <button type="button" class="ed-btn ed-btn--ghost ed-btn--sm act-retry">Повторить</button>' : "";
  container.querySelector(".act-retry")?.addEventListener("click",
    () => _reloadRecent(container, container._failedAppend, container._failedCount));
  const moreBtn = container.querySelector("#avActMore");
  moreBtn.hidden = !items.length || !container._recentHasMore || !!container._recentError;
  moreBtn.disabled = !!container._recentBusy;
  moreBtn.textContent = container._recentBusy ? "Загружаем…" : "Показать ещё 10";
}

const PAGE_MAX = 50;  // больше limit /activity/recent не принимает

/** Грузит count действий (обычно 10, больше 50 — частями по 50) через container._fetchRecent (в профиле —
 *  /profile/{handle}/activity/recent) с группой, днём и offset: append дописывает к ленте, иначе заменяет. Устаревший
 *  ответ отбрасывается, hidden — _hideActivity, сбой любой части — ошибка с «Повторить» (тот же count) и прежняя
 *  лента; дозагрузка во время загрузки не начинается */
export async function _reloadRecent(container, append = false, count = 10) {
  if (!container._fetchRecent || (append && container._recentBusy)) return;
  const seq = container._recentSeq = (container._recentSeq || 0) + 1;
  container._recentBusy = true;
  container._recentError = false;
  _paintRecent(container);
  const offset = append ? (container._recentItems || []).length : 0, items = [];
  let r = { has_more: true };
  for (let part = Math.ceil(count / PAGE_MAX); part > 0 && items.length < count && r?.has_more; part--) {
    r = await container._fetchRecent({
      group: container._recentGroup, offset: offset + items.length,
      limit: Math.min(PAGE_MAX, count - items.length), date: container._dayFilter,
    }).catch(() => null);
    if (seq !== container._recentSeq || !container.isConnected) return;
    if (r?.hidden) { _hideActivity(container); return; }
    if (Array.isArray(r?.items)) items.push(...r.items); else r = null;
  }
  if (r) {
    container._recentItems = append ? [...container._recentItems, ...items] : items;
    container._recentHasMore = !!r.has_more;
  } else {
    Object.assign(container, { _recentError: true, _failedAppend: append, _failedCount: count });
  }
  container._recentBusy = false;
  _paintRecent(container);
}
