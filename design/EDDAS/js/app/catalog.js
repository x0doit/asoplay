/*
 * Каталог: поиск, топ, сезон, тренд и фильмы — панель фильтров и жанров, выдача Jikan, а для поиска по-русски —
 * Shikimori, строки о совпадениях и учтённых фильтрах, пейджер и сбой каталога.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $, $$ } from "./base.js";
import { tr, trGenre, hasCyrillic } from "./text.js";
import { season, SEASON_RU, year, renderCatalogFailure, api } from "./api.js";
import { renderGrid, renderSkeletons } from "./cards.js";
import { setActiveNav } from "./home.js";
import { getGenres, CATALOG_TITLES, _shikiToJikan, ANY_GENRES_MAX, _catalogDefaults } from "./genres.js";
import { catalogHtml } from "./catalog-html.js";
import { catalogPathFor, renderPager } from "./pager.js";
import { nav } from "./route.js";

/** Каталог вида kind (поиск, топ, сезон, тренд, фильмы) по запросу queryStr: панель фильтров и жанров и выдача с
 *  Jikan — кириллический запрос только в поиске идёт через Shikimori, в остальных видах q уходит в Jikan; «любой из»
 *  жанров — запрос на жанр, не больше трёх, выдача сливается без повторов; строки «Показаны лучшие совпадения» и
 *  «Учтены / не учтены», пейджер и сбой каталога */
export async function viewCatalog(kind, queryStr) {
  setActiveNav(kind);
  const p = new URLSearchParams(queryStr || "");
  const page = Math.max(1, Number(p.get("page") || 1));
  const q = p.get("q") || "";
  const type = p.get("type") || "";
  const status = p.get("status") || "";
  const fromYear = p.get("from_year") || "";
  const toYear = p.get("to_year") || "";
  const genres = [...new Set((p.get("genres") || "").split(",").filter(Boolean))];  // повтор места не занимает, как на сервере
  const genresAll = p.get("genres_all") === "1";
  const order = p.get("order_by") || "";
  const sort = p.get("sort") || "";

  const isSearch = kind === "search";
  const title = kind === "season" ? `Сезон: ${tr(SEASON_RU, season()).toLowerCase()} ${year()}`
    : isSearch && q ? `Поиск: «${q}»` : CATALOG_TITLES[kind];
  const typeFixed = kind === "movies";

  $("#outlet").innerHTML = catalogHtml({
    q, type, status, fromYear, toYear, genresAll, order, sort, isSearch, title, typeFixed,
  });

  // The query lives in the search field, so the badge counts only what the panel holds.
  const activeCount = [type, status, fromYear, toYear, order, sort, genres.length ? "y" : ""].filter(Boolean).length;
  if (activeCount) {
    $("#filterCount").textContent = String(activeCount);
    $("#filterCount").hidden = false;
  }

  const genreBox = $("#cfGenres");
  getGenres().then(list => {
    const box = genreBox;
    if (!box.isConnected) return;
    box.innerHTML = list.length ? "" : `<span class="cf-note">Список жанров не загрузился. Остальные фильтры работают.</span>`;
    list.forEach(g => {
      const chip = document.createElement("button");
      const active = genres.includes(String(g.mal_id));
      chip.type = "button";
      chip.className = "ed-chip cf-chip" + (active ? " is-active" : "");
      chip.setAttribute("aria-pressed", String(active));
      chip.dataset.id = g.mal_id;
      chip.textContent = trGenre(g.name);
      chip.addEventListener("click", () => {
        const on = chip.classList.toggle("is-active");
        chip.setAttribute("aria-pressed", String(on));
      });
      box.appendChild(chip);
    });
  });

  const applyFilters = () => {
    const params = new URLSearchParams();
    if (isSearch) {
      const qv = $("#sfQ")?.value.trim();
      if (qv) params.set("q", qv);
    } else if (q) params.set("q", q);
    if (!typeFixed) {
      const t = $("#cfType")?.value; if (t) params.set("type", t);
    }
    const st = $("#cfStatus")?.value; if (st) params.set("status", st);
    const fy = $("#cfFrom")?.value.trim(); if (fy) params.set("from_year", fy);
    const ty = $("#cfTo")?.value.trim(); if (ty) params.set("to_year", ty);
    const od = $("#cfOrder")?.value; if (od) params.set("order_by", od);
    if ($("#cfSortAsc")?.checked) params.set("sort", "asc");
    const active = [...$$("#cfGenres .cf-chip.is-active")].map(b => b.dataset.id).join(",");
    if (active) params.set("genres", active);
    if ($("#cfGenresAll")?.checked && active.includes(",")) params.set("genres_all", "1");
    const qs = params.toString();
    nav(qs ? `/${catalogPathFor(kind)}?${qs}` : `/${catalogPathFor(kind)}`);
  };

  const setFilterOpen = (open) => {
    $("#catalogFilter").hidden = !open;
    $("#filterToggle").setAttribute("aria-expanded", String(open));
  };
  $("#filterToggle").addEventListener("click", () => setFilterOpen($("#catalogFilter").hidden));
  if (activeCount) setFilterOpen(true);
  $("#cfApply").addEventListener("click", applyFilters);
  $("#cfReset").addEventListener("click", () => nav(`/${catalogPathFor(kind)}`));
  $("#searchForm")?.addEventListener("submit", e => { e.preventDefault(); applyFilters(); });

  const g = $("#g");
  const pager = $("#pager");
  // Строки над и под сеткой — этого вида: ответ, пришедший после ухода со страницы, в новую их не пишет
  const [note, more] = [$("#catalogNote"), $("#catalogMore")];
  const russianSearch = isSearch && q && hasCyrillic(q);
  renderSkeletons(g, 24);
  try {
    let data, pagination, truncated = false, ignored = [], used = [];
    const seasonSimple = kind === "season" && !genres.length && !fromYear && !toYear && !q && !status && !order && !sort;
    // Поиск на русском — MAL/Jikan не индексирует русские названия, поэтому при
    // кириллическом запросе мы идём через Shikimori и нормализуем его ответ
    // в Jikan-формат, чтобы остальной рендер не изменился.

    if (seasonSimple) {
      const p = { page: String(page) };
      if (type) p.filter = type;
      ({ data, pagination } = await api.seasonNow(p));
    } else if (russianSearch) {
      // Фильтры и сортировку применяет сервер; страницы — его (pagination в форме Jikan)
      const filters = Object.entries({ type, status, from_year: fromYear, to_year: toYear, genres: genres.join(","),
        genres_all: genresAll ? "1" : "", order_by: order, sort }).filter(([, v]) => v);
      const raw = await api.shikiSearch(q, 24, page, Object.fromEntries(filters));
      data = (raw?.data || []).map(_shikiToJikan).filter(Boolean);
      pagination = raw?.pagination || { last_visible_page: page, has_next_page: false };
      [used, ignored] = [raw?.used_genres || [], raw?.ignored_genres || []];
      truncated = raw?.truncated === true;
    } else {
      const defaults = _catalogDefaults(kind);
      const baseParams = { ...defaults, page: String(page) };
      if (q) baseParams.q = q;
      if (!typeFixed && type) baseParams.type = type;
      else if (typeFixed) baseParams.type = defaults.type;
      if (status) baseParams.status = status;
      if (fromYear) baseParams.start_date = `${fromYear}-01-01`;
      // С текстом верх лет — по дате начала (start_to режет наш каталог); без текста — end_date MAL (конец показа)
      if (toYear) baseParams[q ? "start_to" : "end_date"] = `${toYear}-12-31`;
      if (order) baseParams.order_by = order;
      if (sort) baseParams.sort = sort;

      if (genres.length <= 1 || genresAll) {
        const params = { ...baseParams };
        if (genres.length) params.genres = genres.join(",");
        ({ data, pagination, truncated } = await api.catalog(params));
      } else {
        // «Любой из» — запрос на жанр, не больше ANY_GENRES_MAX: MAL — раз в секунду на весь сервер, а с текстом и верхом
        // лет каждый запрос листает до START_TO_PAGES страниц (core/classes/jikan/catalog.py)
        [used, ignored] = [genres.slice(0, ANY_GENRES_MAX), genres.slice(ANY_GENRES_MAX)];
        const results = await Promise.all(used.map(gid => api.catalog({ ...baseParams, genres: gid })));
        truncated = results.some(r => r.truncated);
        const seen = new Set();
        const merged = [];
        let maxPage = 0;
        for (const r of results) {
          for (const item of r.data || []) {
            if (!item?.mal_id || seen.has(item.mal_id)) continue;
            seen.add(item.mal_id);
            merged.push(item);
          }
          const lp = r.pagination?.last_visible_page || 0;
          if (lp > maxPage) maxPage = lp;
        }
        data = merged;
        pagination = { last_visible_page: maxPage, has_next_page: maxPage > page };
      }
    }
    if (!g.isConnected) return;
    const line = (el, text) => Object.assign(el, { textContent: text, hidden: !text });  // и показывает, и прячет
    renderGrid(g, data, 24, kind);
    renderPager(pager, kind, queryStr || "", page, pagination);
    // Под сеткой — по отрисованным карточкам: пустая сетка (и та, где renderGrid отбросил PV, CM, клипы) сама говорит
    // «ничего не найдено», «лучшие совпадения» к ней не к месту
    line(more, truncated && g.querySelector(".av-card") ? "Показаны лучшие совпадения — уточните запрос" : "");
    if (!ignored.length) return;
    // Под фильтром — когда придут имена жанров, сетка их не ждёт. «Любой из» с несколькими жанрами называет и взятые —
    // выдача по ним; «все выбранные» — только не учтённые
    const names = new Map((await getGenres()).map(x => [String(x.mal_id), trGenre(x.name)]));
    if (!g.isConnected) return;
    const named = list => list.map(id => names.get(String(id)) || String(id)).join(", ");
    const anyOf = genres.length > 1 && !genresAll && used.length;
    line(note, anyOf ? `Учтены: ${named(used)}. Не учтены: ${named(ignored)}` : `Не учтены: ${named(ignored)}`);
  } catch (e) { renderCatalogFailure(g, e, russianSearch); }
}
