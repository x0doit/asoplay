/*
 * Общее для страниц со списками: подписи, значки и порядок списков, формы слова «тайтл», карточки,
 * загрузка, пустые состояния, счётчики и меню карточки (меню не вылезает за экран).
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson, esc } from "./context.js";

export const LIST_LABELS = {
  watching:  { one: "Смотрю",        many: "Смотрю" },
  planned:   { one: "В планах",      many: "В планах" },
  completed: { one: "Просмотрено",   many: "Просмотрено" },
  dropped:   { one: "Брошено",       many: "Брошено" },
  postponed: { one: "Отложено",      many: "Отложено" },
  favorite:  { one: "Избранное",     many: "Избранное" },
};
const LIST_ICONS = {
  watching: "fa-eye", planned: "fa-bookmark", completed: "fa-circle-check",
  postponed: "fa-pause", dropped: "fa-ban", favorite: "fa-star",
};
export const LIST_ORDER = ["watching", "planned", "completed", "postponed", "dropped", "favorite"];
// «Избранное» (favorite) живёт отдельно — /my/favorites. В /my/lists
// показываем только взаимоисключающие статусы.
export const LIST_ORDER_MYLISTS = ["watching", "planned", "completed", "postponed", "dropped"];
export const TITLE_FORMS = ["тайтл", "тайтла", "тайтлов"];

/** HTML сетки карточек избранного из записей items (/account/lists) через ctx.makeCard, постер —
 *  poster_url или cover; пусто — заглушка «В избранном пока пусто» со ссылкой на топ. Отдаётся
 *  строкой (outerHTML), поэтому обработчики карточек из makeCard не переносятся. */
export function _listCards(items) {
  if (!items.length) return ctx.errorPage({
    title: "В избранном пока пусто",
    message: "Отмечайте тайтлы звёздочкой на их странице, и они появятся здесь.",
    action: { href: "/top", label: "Открыть топ" },
    icon: "far fa-star",
  });
  const g = document.createElement("div");
  g.className = "ed-grid av-grid";
  items.forEach(v => g.appendChild(ctx.makeCard({
    mal_id: v.mal_id, title: v.title || "", _ru: v.title || "",
    images: { jpg: { large_image_url: v.poster_url || v.cover } },
  })));
  return g.outerHTML;
}

/** Записи списков: GET /account/lists, со status — только этот статус (favorite — избранное);
 *  сбой — пустой массив. */
export async function _listsFetch(status) {
  try {
    const params = status ? `?status=${encodeURIComponent(status)}` : "";
    return await _fetchJson(`/account/lists${params}`);
  } catch (_) { return []; }
}

/** HTML пустой вкладки status в «Списках» (ctx.errorPage): «В списке «…» пока пусто», подсказка про
 *  меню «В список» и ссылка на топ. */
export function _listEmptyState(status) {
  return ctx.errorPage({
    title: `В списке «${LIST_LABELS[status].one}» пока пусто`,
    message: "Откройте страницу аниме и выберите статус в меню «В список».",
    action: { href: "/top", label: "Открыть топ" },
    icon: "fas fa-list",
  });
}

/** Сдвинуть на delta счётчик вкладки status в «Списках» (#avListTabs) без запроса к серверу:
 *  не ниже 0; ноль — бейдж .ed-tabs__count убирается, нет бейджа — создаётся; нет вкладки — ничего. */
export function _bumpListCount(status, delta) {
  const tab = document.querySelector(`#avListTabs [data-status="${status}"]`);
  if (!tab) return;
  let badge = tab.querySelector(".ed-tabs__count");
  const next = Math.max(0, Number(badge?.textContent || 0) + delta);
  if (!next) { badge?.remove(); return; }
  if (!badge) {
    badge = document.createElement("span");
    badge.className = "ed-tabs__count";
    tab.appendChild(badge);
  }
  badge.textContent = String(next);
}

/** Карточка со всплывающим меню «переместить/удалить». Рендерится как строка
 *  HTML, обработчики вешаются через делегирование в _bindListCardActions. */
export function _listCardWithActions(v, currentStatus) {
  const mal = Number(v.mal_id);
  const src = v.poster_url ? ctx.imgUrl(v.poster_url) : "";
  const title = v.title || `#${mal}`;
  const autoBadge = v.status_source === "auto"
    ? `<span class="tile-flag" title="Статус выставлен автоматически">Автостатус</span>`
    : "";
  // Опции перемещения = все статусы КРОМЕ текущего. Плюс «Убрать из списков».
  const moveOptions = LIST_ORDER_MYLISTS.filter(s => s !== currentStatus).map(s =>
    `<button type="button" class="ed-menu__item lp-option" role="menuitem" data-action="move" data-status="${s}"><i class="fas ${LIST_ICONS[s]}" aria-hidden="true"></i>${esc(LIST_LABELS[s].one)}</button>`
  ).join("");
  return `
    <div class="av-card-wrap" data-mal="${mal}">
      <a class="ed-tile av-card" href="/anime/${mal}/" data-mal="${mal}">
        <span class="ed-tile__media av-card-img">
          <i class="fas fa-film" aria-hidden="true"></i>
          <img src="${esc(src)}" alt="${esc(title)}"
               onerror="this.dataset.broken='1';this.removeAttribute('src');">
          ${autoBadge}
        </span>
        <span class="ed-tile__title av-card-title" title="${esc(title)}">${esc(title)}</span>
        <span class="ed-tile__meta av-card-meta">${esc(LIST_LABELS[currentStatus]?.one || "")}</span>
      </a>
      <button type="button" class="ed-iconbtn tile-action card-action-menu" title="Действия"
              data-mal="${mal}" aria-haspopup="menu" aria-expanded="false" aria-label="Действия с «${esc(title)}»">
        <i class="fas fa-ellipsis" aria-hidden="true"></i>
      </button>
      <div class="ed-menu card-action-pop" role="menu" hidden>
        <div class="card-action-title">Перенести в список</div>
        ${moveOptions}
        <div class="ed-menu__divider" role="separator"></div>
        <button type="button" class="ed-menu__item is-danger lp-option lp-danger" role="menuitem" data-action="remove"><i class="fas fa-xmark" aria-hidden="true"></i>Убрать из списков</button>
      </div>
    </div>`;
}

/** Меню у узкой карточки может вылезти за экран — вернуть его внутрь, как FitMenu() в AnimeSocial */
export function _fitMenu(pop) {
  pop.style.left = pop.style.right = "";
  const gap = 8;
  // Видимая ширина: прямоугольник корня — без жёлоба полосы прокрутки (у html нет полей и ширины)
  const edge = document.documentElement.getBoundingClientRect().width;
  const r = pop.getBoundingClientRect();
  // Read the offset before touching the styles: right: auto alone sends the menu to its static position.
  const left = pop.offsetLeft;
  if (r.left < gap) {
    pop.style.right = "auto";
    pop.style.left = `${left + gap - r.left}px`;
  } else if (r.right > edge - gap) {
    pop.style.right = "auto";
    pop.style.left = `${left - (r.right - edge + gap)}px`;
  }
}

/** Карточкам списка в grid — класс is-menu-open и aria-expanded у «⋯» по тому, открыто ли их меню */
export function _syncCardMenus(grid) {
  grid.querySelectorAll(".av-card-wrap").forEach(wrap => {
    const pop = wrap.querySelector(".card-action-pop");
    wrap.classList.toggle("is-menu-open", !!pop && !pop.hidden);
    wrap.querySelector(".card-action-menu")?.setAttribute("aria-expanded", String(!!pop && !pop.hidden));
  });
}
