/*
 * Путь и пейджер каталога, случайный тайтл и страница жанра — с живой сеткой (js/app/live-grids.js).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { BACKEND, $, esc, errorPage } from "./base.js";
import { genreTitle } from "./text.js";
import { fetchJson, renderCatalogFailure, api } from "./api.js";
import { renderGrid, renderSkeletons, serverTiles, adoptTiles } from "./cards.js";
import { setActiveNav } from "./home.js";
import { liveCards } from "./live-grids.js";
import { routeVersion, nav } from "./route.js";

/** Путь каталога для вида kind: поиск — catalog, остальные — по имени вида */
export function catalogPathFor(kind) { return kind === "search" ? "catalog" : kind; }

/** Пейджер каталога: «назад», первая и последняя страницы и по две по сторонам от текущей с многоточием на пропусках,
 *  «вперёд»; ссылки на тот же запрос, у первой страницы — без page; страница одна — пусто */
export function renderPager(el, kind, queryStr, page, pag) {
  el.innerHTML = "";
  const last = pag?.last_visible_page || (pag?.has_next_page ? page + 1 : page);
  if (last <= 1) return;
  const frag = document.createDocumentFragment();
  const mkBtn = (label, targetPage, opts = {}) => {
    const b = document.createElement(opts.disabled ? "span" : "a");
    b.className = "ed-btn ed-btn--sm pager-btn " + (opts.current ? "ed-btn--secondary" : "ed-btn--ghost")
      + (opts.disabled ? " is-disabled" : "");
    if (opts.icon) {
      b.innerHTML = `<i class="fas ${opts.icon}" aria-hidden="true"></i>`;
      b.setAttribute("aria-label", label);
      b.title = label;
    } else b.textContent = label;
    if (opts.current) b.setAttribute("aria-current", "page");
    if (opts.disabled) b.setAttribute("aria-disabled", "true");
    else {
      const p = new URLSearchParams(queryStr || "");
      if (targetPage <= 1) p.delete("page");
      else p.set("page", targetPage);
      b.href = `/${catalogPathFor(kind)}${p.toString() ? "?" + p.toString() : ""}`;
    }
    return b;
  };
  frag.appendChild(mkBtn("Предыдущая страница", page - 1, { disabled: page <= 1, icon: "fa-chevron-left" }));
  const pages = new Set([1, last, page, page - 1, page + 1, page - 2, page + 2]);
  const sorted = [...pages].filter(n => n >= 1 && n <= last).sort((a, b) => a - b);
  let prev = 0;
  for (const n of sorted) {
    if (n - prev > 1) {
      const dot = document.createElement("span");
      dot.className = "pager-dots";
      dot.textContent = "…";
      frag.appendChild(dot);
    }
    frag.appendChild(mkBtn(String(n), n, { current: n === page }));
    prev = n;
  }
  frag.appendChild(mkBtn("Следующая страница", page + 1, { disabled: page >= last, icon: "fa-chevron-right" }));
  el.appendChild(frag);
}

/** Случайный тайтл: заглушка ожидания, до двух попыток (/random/watchable, затем api.random) и переход на найденный;
 *  ушли со страницы — ничего, обе попытки мимо — сбой каталога */
export async function viewRandom() {
  const route = routeVersion;
  setActiveNav("random");
  const outlet = $("#outlet");
  outlet.innerHTML = `
    <div class="ed-empty random-loader" role="status">
      <div class="ed-empty__icon"><span class="ed-spinner" aria-hidden="true"></span></div>
      <h1 class="ed-empty__title">Подбираем случайное аниме</h1>
      <p class="ed-empty__text" id="avRandStatus">Выбираем тайтл из каталога…</p>
      <p class="random-progress" id="avRandProgress"></p>
    </div>`;
  const setStatus = (txt) => { const el = $("#avRandStatus"); if (el) el.textContent = txt; };
  const setProgress = (i, max) => { const el = $("#avRandProgress"); if (el) el.textContent = max ? `Попытка ${i} из ${max}` : ""; };

  for (let i = 0; i < 2; i++) {
    if (route !== routeVersion) return;
    setProgress(i + 1, 2);
    if (i) setStatus("Ищем в каталоге MyAnimeList…");
    try {
      const r = i ? await api.random() : await fetchJson(`${BACKEND}/random/watchable?_=${Date.now()}`, { timeout: 9000 });
      if (route !== routeVersion) return;
      if (r?.mal_id) {
        setStatus(`Открываем «${r.title || "MAL #" + r.mal_id}»`);
        nav(`/anime/${r.mal_id}/`, { replace: true });  // /random — не страница: «Назад» к нему выбрал бы снова
        return;
      }
    } catch { /* retry */ }
  }
  if (route !== routeVersion) return;
  outlet.innerHTML = errorPage({
    title: "Каталог временно недоступен",
    message: "Не удалось получить случайное аниме из доступных источников. Попробуйте ещё раз чуть позже.",
    action: { href: "/random", label: "Попробовать ещё раз" },
    secondary: { href: "/", label: "На главную" },
  });
}

/** Страница жанра id: заголовок с русским названием и сетка до 24 тайтлов; сбой — сбой каталога, сбой перечитывания
 *  живой сетки — показанное остаётся */
export async function viewGenre(id, name) {
  setActiveNav(null);
  const server = serverTiles(`genre:${id}`, "#g");
  $("#outlet").innerHTML = `
    <div class="page-stack">
      <div class="page-head"><h1 class="page-head__title">Жанр: ${esc(genreTitle(name))}</h1></div>
      <section class="ed-panel catalog-results"><div class="ed-panel__body"><div class="ed-grid av-grid catalog-grid" id="g"></div></div></section>
    </div>`;
  const g = $("#g");
  adoptTiles(g, server) || renderSkeletons(g, 18);
  await liveCards(g, {
    read: fresh => api.byGenre(id, 24, fresh),
    draw: data => renderGrid(g, data),
    fail: e => { if (!g.hasAttribute("data-ssr-tiles")) renderCatalogFailure(g, e); },  // плитки сервера остаются
  });
}
