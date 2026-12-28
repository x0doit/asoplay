/*
 * Списки публичного профиля: строка счётчиков и вкладки по статусам с сеткой тайтлов; у своего
 * профиля — живые списки.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson } from "./context.js";
import { _privacyGate } from "./ui.js";
import { _freshListCounts, _paintTabCounts, setLiveLists } from "./live-lists.js";
import { LIST_ORDER_MYLISTS } from "./lists-common.js";

/** Строка счётчиков профиля: «N в списках, N просмотрено, N в избранном»; в списках — сумма пяти списков
 *  страницы «Мои списки» */
export function _profileStats(counts) {
  const inLists = LIST_ORDER_MYLISTS.reduce((n, s) => n + (counts[s] || 0), 0);
  return [`${inLists} в списках`, `${counts.completed || 0} просмотрено`, `${counts.favorite || 0} в избранном`].join(", ");
}

/** Списки профиля: вкладки по статусам (сначала — первая непустая из «Моих списков»), сетка тайтлов вкладки с
 *  кешем и плавной сменой, ошибка — заглушкой; у своего профиля — живые списки: числа вкладок, строка итогов и открытая
 *  вкладка обновляются на месте */
export function _profileLists(profile, handle, is_owner, counts) {
  const listCache = new Map();
  let listSeq = 0;

  const buildListHtml = (r) => {
    if (r.hidden) {
      return {
        html: _privacyGate("Списки скрыты настройками приватности."),
        items: [],
      };
    }
    if (!r.items.length) {
      return {
        html: ctx.errorPage({
          title: "В этом списке пока пусто",
          message: is_owner ? "Выберите статус на странице аниме, и тайтл появится здесь." : "Пользователь ещё не добавил сюда тайтлы.",
          icon: "fas fa-list",
        }),
        items: [],
      };
    }
    const grid = document.createElement("div");
    grid.className = "ed-grid av-grid";
    r.items.forEach(v => grid.appendChild(ctx.makeCard({
      mal_id: v.mal_id, title: v.title || "", _ru: v.title || "",
      images: { jpg: { large_image_url: v.poster_url } },
    })));
    return { html: grid.outerHTML, items: r.items };
  };

  const paintList = (status, html, items = [], seq = listSeq) => {
    const list = profile.querySelector("#avProfileList");
    if (!list) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    const hadRealContent = !!list.querySelector(".profile-list-panel:not(.profile-list-loading)");
    const h = list.offsetHeight;
    if (h > 0) list.style.minHeight = `${h}px`;

    const swap = () => {
      if (seq !== listSeq || !profile.isConnected) return;
      list.dataset.status = status;
      list.innerHTML = `<div class="profile-list-panel">${html}</div>`;
      const grid = list.querySelector(".av-grid");
      if (grid && items.length && ctx.enrichWithShiki) ctx.enrichWithShiki(grid, items);
      requestAnimationFrame(() => {
        list.classList.remove("is-switching", "is-loading");
        list.removeAttribute("aria-busy");
        list.style.minHeight = "";
      });
    };

    if (reduce || !hadRealContent) {
      swap();
      return;
    }
    list.classList.add("is-switching");
    window.setTimeout(swap, 130);
  };

  const loadTab = async (status) => {
    const list = profile.querySelector("#avProfileList");
    if (!list) return;
    const seq = ++listSeq;

    const cached = listCache.get(status);
    if (cached) {
      paintList(status, cached.html, cached.items);
      return;
    }

    list.setAttribute("aria-busy", "true");
    if (list.innerHTML.trim()) {
      list.classList.add("is-loading");
    } else {
      list.innerHTML = `<div class="profile-list-panel profile-list-loading">${ctx.loadingBlock()}</div>`;
    }

    try {
      const r = await _fetchJson(`/profile/${encodeURIComponent(handle)}/lists?status=${status}`);
      if (seq !== listSeq) return;
      const next = buildListHtml(r);
      listCache.set(status, next);
      paintList(status, next.html, next.items);
    } catch (_) {
      if (seq !== listSeq) return;
      paintList(status, ctx.errorPage({
        title: "Не удалось загрузить список",
        message: "Сервер не ответил. Обновите страницу.",
        variant: "sad",
      }));
    }
  };
  const tabsEl = profile.querySelector("#avProfileTabs");
  const initial = LIST_ORDER_MYLISTS.find(s => (counts[s] || 0) > 0) || "watching";
  [...tabsEl.querySelectorAll(".seg-item")].forEach(el => {
    el.classList.toggle("is-active", el.dataset.status === initial);
    el.setAttribute("aria-pressed", String(el.dataset.status === initial));
    el.addEventListener("click", (e) => {
      e.preventDefault();
      [...tabsEl.querySelectorAll(".seg-item")].forEach(x => {
        x.classList.toggle("is-active", x === el);
        x.setAttribute("aria-pressed", String(x === el));
      });
      loadTab(el.dataset.status);
    });
  });
  loadTab(initial);
  // Свой профиль: запись списка сменилась (кадр «lists») — счётчики, строка итогов и открытая вкладка обновляются
  // на месте; открытая вкладка перерисовывается, когда придёт новый список, без экрана загрузки
  if (is_owner) {
    const stage = profile.querySelector("#avProfileList");
    setLiveLists({
      root: stage,
      apply: async () => {
        listCache.clear();
        const current = stage.dataset.status;
        const seq = ++listSeq;
        const [r, fresh] = await Promise.all([
          current ? _fetchJson(`/profile/${encodeURIComponent(handle)}/lists?status=${current}`).catch(() => null) : null,
          _freshListCounts(),
        ]);
        if (r && seq === listSeq) {
          const next = buildListHtml(r);
          listCache.set(current, next);
          paintList(current, next.html, next.items, seq);
        }
        if (fresh) {
          _paintTabCounts(tabsEl, fresh);
          const statsEl = profile.querySelector(".profile-stats");
          if (statsEl) statsEl.textContent = _profileStats(fresh);
        }
      },
    });
  }
}
