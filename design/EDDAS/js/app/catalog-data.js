/*
 * Данные страницы каталога: текущий сезон, поиск по-русски через Shikimori или выдача Jikan по фильтрам, где «любой
 * из» жанров — запрос на жанр, не больше ANY_GENRES_MAX, со слиянием без повторов. fresh — мимо кеша браузера:
 * перечитывание живой сетки (js/app/live-grids.js).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { api } from "./api.js";
import { _shikiToJikan, ANY_GENRES_MAX, _catalogDefaults } from "./genres.js";

/** Страница page вида kind по фильтрам f (поля запроса каталога; russianSearch — кириллица в поиске):
 *  { data, pagination, truncated, used, ignored } — used и ignored — учтённые и не учтённые жанры */
export async function catalogData(f, fresh = false) {
  const { kind, page, q, type, status, fromYear, toYear, genres, genresAll, order, sort, typeFixed } = f;
  let data, pagination, truncated = false, ignored = [], used = [];
  const seasonSimple = kind === "season" && !genres.length && !fromYear && !toYear && !q && !status && !order && !sort;
  // Поиск на русском — MAL/Jikan не индексирует русские названия, поэтому при
  // кириллическом запросе мы идём через Shikimori и нормализуем его ответ
  // в Jikan-формат, чтобы остальной рендер не изменился.

  if (seasonSimple) {
    const p = { page: String(page) };
    if (type) p.filter = type;
    ({ data, pagination } = await api.seasonNow(p, fresh));
  } else if (f.russianSearch) {
    // Фильтры и сортировку применяет сервер; страницы — его (pagination в форме Jikan)
    const filters = Object.entries({ type, status, from_year: fromYear, to_year: toYear, genres: genres.join(","),
      genres_all: genresAll ? "1" : "", order_by: order, sort }).filter(([, v]) => v);
    const raw = await api.shikiSearch(q, 24, page, Object.fromEntries(filters), fresh);
    data = (raw?.data || []).map(_shikiToJikan).filter(Boolean);
    pagination = raw?.pagination || { last_visible_page: page, has_next_page: false };
    [used, ignored] = [raw?.used_genres || [], raw?.ignored_genres || []];
    truncated = raw?.truncated === true;
  } else {
    const defaults = _catalogDefaults(kind);
    const baseParams = { ...defaults, page: String(page) };
    // Каталог и поиск с текстом — все тайтлы; подборки (Топ, Сезон, Сейчас смотрят, Фильмы) — без 18+, как главная,
    // а выбранные в них «Хентай» и «Эротика» api.js отдаёт целиком
    if (kind === "search" || q) baseParams.sfw = "false";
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
      ({ data, pagination, truncated } = await api.catalog(params, fresh));
    } else {
      // «Любой из» — запрос на жанр, не больше ANY_GENRES_MAX: MAL — раз в секунду на весь сервер, а с текстом и верхом
      // лет каждый запрос листает до START_TO_PAGES страниц (core/classes/jikan/catalog.py)
      [used, ignored] = [genres.slice(0, ANY_GENRES_MAX), genres.slice(ANY_GENRES_MAX)];
      const results = await Promise.all(used.map(gid => api.catalog({ ...baseParams, genres: gid }, fresh)));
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
  return { data, pagination, truncated, used, ignored };
}
