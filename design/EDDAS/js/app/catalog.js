/*
 * Каталог: поиск, топ, сезон, тренд и фильмы — панель фильтров и жанров, выдача Jikan, а для поиска по-русски —
 * Shikimori (данные — js/app/catalog-data.js), строки о совпадениях и учтённых фильтрах, пейджер и сбой каталога.
 * Сетка живая: правки скрытых тайтлов в панели доходят до открытой страницы (js/app/live-grids.js). Глубокую страницу,
 * которую сервер ещё собирает, каталог ждёт сам: заглушка, над сеткой строка «Готовим страницу», если первого ответа
 * нет 2 с, и повтор после 503 с Retry-After.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $, $$ } from "./base.js";
import { tr, trGenre, hasCyrillic } from "./text.js";
import { season, SEASON_RU, year, renderCatalogFailure } from "./api.js";
import { renderGrid, renderSkeletons, serverTiles, adoptTiles } from "./cards.js";
import { setActiveNav } from "./home.js";
import { getGenres, CATALOG_TITLES } from "./genres.js";
import { catalogHtml } from "./catalog-html.js";
import { catalogData } from "./catalog-data.js";
import { liveGrid } from "./live-grids.js";
import { catalogPathFor, renderPager } from "./pager.js";
import { nav } from "./route.js";

/** Сервер ещё собирает страницу: 503 с Retry-After — повтор через столько секунд, пока ответ такой и страница та же;
 *  503 без Retry-After (пауза MAL после 429) и прочие сбои — сразу блок сбоя */
const preparing = e => e?.status === 503 && e.retryAfter > 0;
/** Столько миллисекунд без первого ответа списка — и над сеткой строка «Готовим страницу»: сервер ждёт сборку
 *  до 25 с, и 503 приходит только тогда */
const PREPARE_MS = 2000;

/** Каталог вида kind (поиск, топ, сезон, тренд, фильмы) по запросу queryStr: панель фильтров и жанров и выдача с
 *  Jikan — кириллический запрос только в поиске идёт через Shikimori, в остальных видах q уходит в Jikan; «любой из»
 *  жанров — запрос на жанр, не больше трёх, выдача сливается без повторов; строки «Показаны лучшие совпадения» и
 *  «Учтены / не учтены», пейджер и сбой каталога; собираемую сервером страницу ждёт с заглушкой и строкой «Готовим
 *  страницу» над сеткой (нет первого ответа за PREPARE_MS или пришло 503 с Retry-After). Плитки разметки сервера
 *  (раздел без строки запроса) встают вместо заглушек и при сбое остаются. Перечитывание живой сетки — та же загрузка
 *  без заглушек и без строки: тот же ответ не трогает страницу, сбой оставляет показанное */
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
  // Разметка сервера есть у раздела без строки запроса и у его страницы ?page=N
  const ssr = !queryStr ? `catalog:${kind}` : page > 1 && queryStr === `page=${page}` ? `catalog:${kind}:${page}` : "";
  const server = ssr ? serverTiles(ssr, "#g") : [];
  const serverPager = ssr ? [...$$(`#outlet > [data-ssr="${ssr}"] #pager > *`)] : [];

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
  if (serverPager.length) pager.replaceChildren(...serverPager);  // пейджер сервера стоит, пока не пришёл ответ
  // Строки над и под сеткой — этого вида: ответ, пришедший после ухода со страницы, в новую их не пишет
  const [note, more] = [$("#catalogNote"), $("#catalogMore")];
  const russianSearch = isSearch && q && hasCyrillic(q);
  // И показывает, и прячет; тот же текст — строку не трогает
  const line = (el, text) => {
    if (el.textContent !== text || el.hidden !== !text) Object.assign(el, { textContent: text, hidden: !text });
  };
  let shown = null;  // нарисованный ответ: из него сетка перерисовывается на правки панели
  // Под сеткой — по отрисованным карточкам: пустая сетка (и та, где renderGrid отбросил PV, CM, клипы) сама говорит
  // «ничего не найдено», «лучшие совпадения» к ней не к месту
  const draw = () => {
    if (!shown) return;
    renderGrid(g, shown.data, 24, kind);
    line(more, shown.truncated && g.querySelector(".av-card") ? "Показаны лучшие совпадения — уточните запрос" : "");
  };
  const filters = { kind, page, q, type, status, fromYear, toYear, genres, genresAll, order, sort, typeFixed,
    russianSearch };
  adoptTiles(g, server) || renderSkeletons(g, 24);
  await liveGrid(g, { redraw: draw, load: async (fresh, isCurrent) => {
    // Строка с начала ожидания, а не после первого 503; ушли со страницы или открыли другие фильтры — не пишется.
    // Над сеткой, на месте строки о жанрах: переход открывает страницу сверху, а под 24 заглушками строки не видно
    const waits = !(fresh && shown);
    const slow = waits ? setTimeout(() => isCurrent() && line(note, "Готовим страницу"), PREPARE_MS) : 0;
    try {
      let res = null;
      try {
        while (!res) {
          try {
            res = await catalogData(filters, fresh);
          } catch (e) {
            // Ушли со страницы, открыли другую или фильтры — повторов нет; перечитывание показанного не ждёт
            if (!preparing(e) || !isCurrent() || (fresh && shown)) throw e;
            line(note, "Готовим страницу");
            await new Promise(resolve => setTimeout(resolve, e.retryAfter * 1000));
            if (!isCurrent()) return;
          }
        }
      } finally {
        clearTimeout(slow);  // ответ, сбой или уход: до сетки, ведь ниже ещё ждём имена жанров
      }
      if (!isCurrent()) return;
      if (waits) line(note, "");  // ответ снимает строку ожидания; строка о жанрах пишется ниже, уже после
      if (JSON.stringify(res.pagination) !== JSON.stringify(shown?.pagination)) {
        renderPager(pager, kind, queryStr || "", page, res.pagination);
      }
      shown = res;
      draw();
      if (!res.ignored.length) return;
      // Под фильтром — когда придут имена жанров, сетка их не ждёт. «Любой из» с несколькими жанрами называет и взятые —
      // выдача по ним; «все выбранные» — только не учтённые
      const names = new Map((await getGenres()).map(x => [String(x.mal_id), trGenre(x.name)]));
      if (!isCurrent()) return;
      const named = list => list.map(id => names.get(String(id)) || String(id)).join(", ");
      const anyOf = genres.length > 1 && !genresAll && res.used.length;
      line(note, anyOf ? `Учтены: ${named(res.used)}. Не учтены: ${named(res.ignored)}` : `Не учтены: ${named(res.ignored)}`);
    } catch (e) {
      if (!isCurrent() || (fresh && shown)) return;
      line(note, "");
      if (!g.hasAttribute("data-ssr-tiles")) renderCatalogFailure(g, e, russianSearch);  // плитки сервера остаются
    }
  } });
}
