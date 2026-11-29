/*
 * Страница друзей. Делится на вспомогательные функции в шаге 3c.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson, socialSiteUrl, socialSiteName, esc } from "./context.js";
import { _pageHead, confirmWithCountdown } from "./ui.js";
import { _asLoginUrl } from "./as-hint.js";
import {
  FRIENDS_STALE, _friendOnline, _applySocialPresence, _applyFriendPresence, _friendItem,
} from "./friend-items.js";
import { _fitMenu } from "./lists-common.js";
import { openGate } from "./gate.js";
import {
  _friendsWatchPanel, _openWriteDialog, _friendActionError, _requestItem, _friendsSuggestPanel,
} from "./friend-panels.js";
import { AS_LOGIN_ERRORS } from "./login-page.js";

/** Страница «Друзья» (/my/friends) из GET /account/friends: вкладки «Все», «В сети», «Заявки»,
 *  «Исходящие», поиск, сбоку «Смотрят сейчас» и «Возможные друзья»; действия — /account/friends/….
 *  Гость — окно входа, без связи с соцсетью — «Войти через …»; строки — по av:presence и av:friendship */
export async function viewMyFriends() {
  ctx.setActive("my-friends");
  if (!ctx.state.user) { openGate("friends"); ctx.nav("/login?next=/my/friends"); return; }
  const site = socialSiteName();
  const outcome = new URLSearchParams(location.search).get("as");
  const notice = AS_LOGIN_ERRORS[outcome]?.(site) || "";
  // Сообщение о входе показываем один раз: после обновления страницы его не должно быть
  if (outcome) history.replaceState(null, "", "/my/friends");
  const searchUrl = `${socialSiteUrl()}/search`;
  ctx.outlet.innerHTML = `
    <div class="page friends-page">
      <div class="page__main">
        ${_pageHead("Друзья", "",
          `<a class="ed-btn ed-btn--secondary" href="${esc(searchUrl)}" target="_blank" rel="noopener"><i class="fas fa-user-plus" aria-hidden="true"></i>Найти друзей</a>`)}
        ${notice ? `<div class="ed-note ed-note--danger" role="alert"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div>${esc(notice)}</div></div>` : ""}
        <section class="ed-panel friends" id="avFriends">${ctx.loadingBlock("Загружаем друзей…")}</section>
      </div>
      <aside class="page__side page__side--sticky" id="avFriendsSide"></aside>
    </div>`;
  const box = ctx.outlet.querySelector("#avFriends");
  const side = ctx.outlet.querySelector("#avFriendsSide");
  let data = null;
  // Заявки грузятся, когда открывают их вкладку; после изменений дружбы — заново
  const pending = { incoming: null, outgoing: null };
  let suggestions = null;
  let filter = "all";
  let query = "";
  let loadedAt = 0;
  let linked = true;
  let noticeTimer = 0;

  const empty = (icon, title, text, action = "") => `
    <div class="ed-empty friends__empty">
      <div class="ed-empty__icon"><i class="${icon}" aria-hidden="true"></i></div>
      <div class="ed-empty__title">${esc(title)}</div>
      <div class="ed-empty__text">${esc(text)}</div>
      ${action ? `<div class="ed-empty__action">${action}</div>` : ""}
    </div>`;

  // Ошибка действия — заметкой в карточке, сама скрывается
  const showNotice = (text) => {
    const el = box.querySelector(".friends__notice");
    if (!el) return;
    el.querySelector("div").textContent = text;
    el.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { el.hidden = true; }, 6000);
  };

  // Карточка с вкладками и поиском строится один раз: поиск не теряет фокус, когда меняются строки
  const frame = () => {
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
    box.querySelector(".ed-search__input").addEventListener("input", (e) => { query = e.target.value; paint(); });
  };

  const loadPending = async (kind) => {
    try {
      pending[kind] = await _fetchJson(`/account/friends/requests?type=${kind}`);
    } catch (exc) {
      pending[kind] = { items: [], total: data?.requests?.[kind] || 0, failed: true };
    }
    if (data) data.requests = { ...data.requests, [kind]: pending[kind].total ?? pending[kind].items.length };
    if (box.isConnected && data) paint();
  };

  const loadSuggestions = async () => {
    try {
      suggestions = (await _fetchJson("/account/friends/suggestions")).items || [];
    } catch (_) {
      suggestions = [];
    }
    if (box.isConnected && data) paint();
  };

  const paint = () => {
    const items = data.items;
    const online = items.filter(_friendOnline);
    const counts = data.requests || { incoming: 0, outgoing: 0 };
    const q = query.trim().toLocaleLowerCase("ru");
    const match = (f) => !q || f.name.toLocaleLowerCase("ru").includes(q);
    box.querySelectorAll("[data-filter]").forEach(b => {
      const on = b.dataset.filter === filter;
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
    if (filter === "incoming" || filter === "outgoing") {
      const page = pending[filter];
      if (!page) {
        list.innerHTML = "";
        nothing.innerHTML = ctx.loadingBlock("Загружаем заявки…");
      } else {
        const shown = page.items.filter(match);
        list.innerHTML = shown.map(u => _requestItem(u, filter)).join("");
        nothing.innerHTML = shown.length ? ""
          : page.failed ? empty("fas fa-user-clock", "Не удалось загрузить заявки", `${site} не ответил. Попробуйте чуть позже.`)
          : q ? empty("fas fa-search", "Никого не нашли", "Проверьте написание имени.")
          : filter === "incoming" ? empty("fas fa-user-clock", "Новых заявок нет", "Здесь появятся люди, которые хотят добавить вас в друзья.")
          : empty("fas fa-paper-plane", "Исходящих заявок нет", "Здесь появятся заявки, которые вы отправили.");
      }
    } else {
      const shown = (filter === "online" ? online : items).filter(match);
      list.innerHTML = shown.map(_friendItem).join("");
      nothing.innerHTML = shown.length ? ""
        : q ? empty("fas fa-search", "Никого не нашли", "Проверьте написание имени или поищите среди всех пользователей.",
            `<a class="ed-btn ed-btn--secondary" href="${esc(searchUrl)}" target="_blank" rel="noopener">Искать везде</a>`)
        : !items.length ? empty("fas fa-user-group", `В ${site} у вас пока нет друзей`,
            `Добавьте друзей в ${site} — здесь появится, кто из них на AsoPlay и что смотрит.`,
            `<a class="ed-btn ed-btn--primary" href="${esc(searchUrl)}" target="_blank" rel="noopener">Найти друзей</a>`)
        : empty("fas fa-circle", "Сейчас никого нет в сети", `Здесь появятся друзья, которые сейчас на AsoPlay или в ${site}.`);
    }
    side.innerHTML = _friendsWatchPanel(items) + _friendsSuggestPanel(suggestions);
  };

  const load = async () => {
    let fresh;
    try {
      fresh = await _fetchJson("/account/friends");
    } catch (_) {
      if (!box.isConnected) return;
      // Уже показанный список не стираем из-за одного сбоя обновления
      if (!data) box.innerHTML = empty("fas fa-user-group", "Не удалось загрузить друзей", `${site} не ответил. Обновите страницу чуть позже.`,
        `<a class="ed-btn ed-btn--primary" href="/my/friends">Повторить</a>`);
      return;
    }
    if (!box.isConnected) return;
    loadedAt = Date.now();
    if (!fresh.connected) {
      linked = false;
      data = null;
      side.innerHTML = "";
      box.innerHTML = empty("fas fa-user-group", `Друзья — из ${site}`,
        `Войдите через ${site}, чтобы видеть друзей: кто сейчас на AsoPlay, кто в сети и что смотрят.`,
        `<a class="ed-btn ed-btn--primary" href="${esc(_asLoginUrl("/my/friends"))}">Войти через ${esc(site)}</a>`);
      return;
    }
    if (!data) frame();
    data = fresh;
    pending.incoming = pending.outgoing = null;
    if (filter === "incoming" || filter === "outgoing") loadPending(filter);
    if (suggestions === null) loadSuggestions();
    paint();
  };

  // Действие с дружбой: кнопка ждёт ответа, ошибка — заметкой; изменения у второго человека и списки
  // приходят событием соцсети profile_friend (av:friendship)
  const act = async (button, method, path, done) => {
    button.disabled = true;
    try {
      const result = await _fetchJson(path, { method });
      if (data && Number.isInteger(result?.friend_requests)) data.requests = { ...data.requests, incoming: result.friend_requests };
      done(result);
    } catch (exc) {
      showNotice(_friendActionError(exc));
      button.disabled = false;
    }
  };
  const dropPending = (kind, id) => {
    const page = pending[kind];
    if (!page) return;
    page.items = page.items.filter(u => u.id !== id);
    page.total = Math.max(0, (page.total || 1) - 1);
    data.requests = { ...data.requests, [kind]: page.total };
  };

  const closeMenus = (except) => box.querySelectorAll(".friends__menu").forEach(pop => {
    if (pop === except) return;
    pop.hidden = true;
    pop.parentElement.querySelector("[data-friend-menu]")?.setAttribute("aria-expanded", "false");
  });
  box.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-filter]");
    if (tab && data) {
      filter = tab.dataset.filter;
      if ((filter === "incoming" || filter === "outgoing") && !pending[filter]) loadPending(filter);
      paint();
      return;
    }
    const write = e.target.closest("[data-friend-write]");
    if (write && data) {
      const f = data.items.find(x => x.id === Number(write.dataset.friendWrite));
      if (f) _openWriteDialog(f);
      return;
    }
    const accept = e.target.closest("[data-friend-accept]");
    if (accept) {
      const id = Number(accept.dataset.friendAccept);
      act(accept, "POST", `/account/friends/${id}/accept`, () => { dropPending("incoming", id); paint(); load(); });
      return;
    }
    const decline = e.target.closest("[data-friend-decline]");
    if (decline) {
      const id = Number(decline.dataset.friendDecline);
      act(decline, "POST", `/account/friends/${id}/decline`, () => { dropPending("incoming", id); paint(); });
      return;
    }
    const cancel = e.target.closest("[data-friend-cancel]");
    if (cancel) {
      const id = Number(cancel.dataset.friendCancel);
      act(cancel, "DELETE", `/account/friends/${id}`, () => { dropPending("outgoing", id); paint(); });
      return;
    }
    const remove = e.target.closest("[data-friend-remove]");
    if (remove && data) {
      closeMenus();
      const id = Number(remove.dataset.friendRemove);
      const f = data.items.find(x => x.id === id);
      confirmWithCountdown({
        title: "Удалить из друзей?",
        body: `${f?.name || "Этот человек"} пропадёт из друзей здесь и в ${site}.`,
        countdownSec: 2,
        yesLabel: "Удалить",
        onConfirm: async () => {
          try {
            await _fetchJson(`/account/friends/${id}`, { method: "DELETE" });
            data.items = data.items.filter(x => x.id !== id);
            paint();
          } catch (exc) {
            showNotice(_friendActionError(exc));
          }
        },
      });
      return;
    }
    const more = e.target.closest("[data-friend-menu]");
    if (more) {
      const pop = more.parentElement.querySelector(".friends__menu");
      closeMenus(pop);
      pop.hidden = !pop.hidden;
      more.setAttribute("aria-expanded", String(!pop.hidden));
      if (!pop.hidden) { _fitMenu(pop); pop.querySelector(".ed-menu__item")?.focus({ preventScroll: true }); }
      return;
    }
    if (e.target.closest(".friends__menu .ed-menu__item")) closeMenus();
  });
  side.addEventListener("click", (e) => {
    const add = e.target.closest("[data-friend-add]");
    if (!add) return;
    const id = Number(add.dataset.friendAdd);
    act(add, "POST", `/account/friends/${id}`, () => {
      const u = suggestions?.find(x => x.id === id);
      if (u) u.sent = true;
      pending.outgoing = null;
      data.requests = { ...data.requests, outgoing: (data.requests?.outgoing || 0) + 1 };
      paint();
    });
  });
  // Друг зашёл, вышел, начал или перестал смотреть — строка и «Смотрят сейчас» меняются сразу
  const onPresence = (e) => {
    if (data && _applyFriendPresence(data.items, e.detail)) paint();
  };
  const onSocialPresence = (e) => {
    if (data && _applySocialPresence(data.items, e.detail)) paint();
  };
  // Заявка, новый друг, отмена или удаление, друг сам удалил аккаунт — где бы это ни случилось, список и заявки
  // перечитываем
  const onFriendship = () => {
    if (!linked) return;
    suggestions = null;
    load();
  };
  const onVisible = () => {
    if (linked && document.visibilityState === "visible" && Date.now() - loadedAt > FRIENDS_STALE) load();
  };
  const onOutside = (e) => { if (!e.target.closest(".friends__menu-wrap")) closeMenus(); };
  const onKey = (e) => { if (e.key === "Escape") closeMenus(); };
  document.addEventListener("av:presence", onPresence);
  document.addEventListener("av:social-presence", onSocialPresence);
  document.addEventListener("av:friendship", onFriendship);
  document.addEventListener("av:friend-deleted", onFriendship);
  document.addEventListener("visibilitychange", onVisible);
  document.addEventListener("pointerdown", onOutside);
  document.addEventListener("keydown", onKey);
  // Занимаем state.current до первого await: роутер снимает подписки при уходе со страницы
  ctx.state.current = {
    destroy: () => {
      clearTimeout(noticeTimer);
      document.removeEventListener("av:presence", onPresence);
      document.removeEventListener("av:social-presence", onSocialPresence);
      document.removeEventListener("av:friendship", onFriendship);
      document.removeEventListener("av:friend-deleted", onFriendship);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("keydown", onKey);
    },
  };
  await load();
}
