/*
 * Карточка страницы «Друзья»: вкладки и поиск, строки по вкладке, пустые состояния, заметка об
 * ошибке и меню «⋯».
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, esc } from "./context.js";
import { _friendOnline, _friendItem } from "./friend-items.js";
import { _friendsWatchPanel, _requestItem, _friendsSuggestPanel } from "./friend-panels.js";

/** Пустое состояние карточки друзей: значок, заголовок, текст и, если передано, действие */
export function _friendsEmpty(icon, title, text, action = "") {
  return `
    <div class="ed-empty friends__empty">
      <div class="ed-empty__icon"><i class="${icon}" aria-hidden="true"></i></div>
      <div class="ed-empty__title">${esc(title)}</div>
      <div class="ed-empty__text">${esc(text)}</div>
      ${action ? `<div class="ed-empty__action">${action}</div>` : ""}
    </div>`;
}

/** Ошибка действия — заметкой в карточке, сама скрывается */
export function _friendsNotice(view, text) {
  const { box } = view;
  const el = box.querySelector(".friends__notice");
  if (!el) return;
  el.querySelector("div").textContent = text;
  el.hidden = false;
  clearTimeout(view.noticeTimer);
  view.noticeTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

/** Карточка с вкладками и поиском строится один раз: поиск не теряет фокус, когда меняются строки */
export function _friendsFrame(view) {
  const { box } = view;
  box.innerHTML = `
      <nav class="ed-tabs ed-tabs--line friends__tabs" aria-label="Списки друзей">
        <button type="button" class="ed-tabs__item" data-filter="all">Все<span class="friends__count" data-count="all"></span></button>
        <button type="button" class="ed-tabs__item" data-filter="online">В сети<span class="friends__count" data-count="online"></span></button>
        <button type="button" class="ed-tabs__item" data-filter="incoming">Заявки<span class="ed-tabs__count" data-count="incoming" hidden></span></button>
        <button type="button" class="ed-tabs__item" data-filter="outgoing">Исходящие<span class="friends__count" data-count="outgoing"></span></button>
      </nav>
      <div class="ed-search friends__search" role="search">
        <i class="ed-search__icon fas fa-search" aria-hidden="true"></i>
        <input class="ed-search__input" type="search" placeholder="Поиск среди друзей" aria-label="Поиск среди друзей" autocomplete="off" />
      </div>
      <div class="ed-note ed-note--danger friends__notice" role="alert" hidden><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div></div></div>
      <div class="friends__list"></div>
      <div class="friends__nothing"></div>`;
  box.querySelector(".ed-search__input").addEventListener("input", (e) => { view.query = e.target.value; _paintFriends(view); });
}

/** Рисует карточку по состоянию: вкладки и их счётчики, строки по вкладке и поиску, пустое
 *  состояние и боковую колонку «Смотрят сейчас» и «Возможные друзья» */
export function _paintFriends(view) {
  const { box, side, site, searchUrl, pending } = view;
  const items = view.data.items;
  const online = items.filter(_friendOnline);
  const counts = view.data.requests || { incoming: 0, outgoing: 0 };
  const q = view.query.trim().toLocaleLowerCase("ru");
  const match = (f) => !q || f.name.toLocaleLowerCase("ru").includes(q);
  box.querySelectorAll("[data-filter]").forEach(b => {
    const on = b.dataset.filter === view.filter;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  box.querySelector('[data-count="all"]').textContent = items.length;
  box.querySelector('[data-count="online"]').textContent = online.length;
  const incoming = box.querySelector('[data-count="incoming"]');
  incoming.textContent = counts.incoming || "";
  incoming.hidden = !counts.incoming;
  box.querySelector('[data-count="outgoing"]').textContent = counts.outgoing || 0;
  const list = box.querySelector(".friends__list");
  const nothing = box.querySelector(".friends__nothing");
  if (view.filter === "incoming" || view.filter === "outgoing") {
    const page = pending[view.filter];
    if (!page) {
      list.innerHTML = "";
      nothing.innerHTML = ctx.loadingBlock("Загружаем заявки…");
    } else {
      const shown = page.items.filter(match);
      list.innerHTML = shown.map(u => _requestItem(u, view.filter)).join("");
      nothing.innerHTML = shown.length ? ""
        : page.failed ? _friendsEmpty("fas fa-user-clock", "Не удалось загрузить заявки", `${site} не ответил. Попробуйте чуть позже.`)
        : q ? _friendsEmpty("fas fa-search", "Никого не нашли", "Проверьте написание имени.")
        : view.filter === "incoming" ? _friendsEmpty("fas fa-user-clock", "Новых заявок нет", "Здесь появятся люди, которые хотят добавить вас в друзья.")
        : _friendsEmpty("fas fa-paper-plane", "Исходящих заявок нет", "Здесь появятся заявки, которые вы отправили.");
    }
  } else {
    const shown = (view.filter === "online" ? online : items).filter(match);
    list.innerHTML = shown.map(_friendItem).join("");
    nothing.innerHTML = shown.length ? ""
      : q ? _friendsEmpty("fas fa-search", "Никого не нашли", "Проверьте написание имени или поищите среди всех пользователей.",
          `<a class="ed-btn ed-btn--secondary" href="${esc(searchUrl)}" target="_blank" rel="noopener">Искать везде</a>`)
      : !items.length ? _friendsEmpty("fas fa-user-group", `В ${site} у вас пока нет друзей`,
          `Добавьте друзей в ${site} — здесь появится, кто из них на AsoPlay и что смотрит.`,
          `<a class="ed-btn ed-btn--primary" href="${esc(searchUrl)}" target="_blank" rel="noopener">Найти друзей</a>`)
      : _friendsEmpty("fas fa-circle", "Сейчас никого нет в сети", `Здесь появятся друзья, которые сейчас на AsoPlay или в ${site}.`);
  }
  side.innerHTML = _friendsWatchPanel(items) + _friendsSuggestPanel(view.suggestions);
}

/** Закрывает открытые меню «⋯» строк, кроме except */
export function _closeFriendMenus(view, except) {
  const { box } = view;
  return box.querySelectorAll(".friends__menu").forEach(pop => {
    if (pop === except) return;
    pop.hidden = true;
    pop.parentElement.querySelector("[data-friend-menu]")?.setAttribute("aria-expanded", "false");
  });
}
