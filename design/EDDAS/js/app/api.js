/*
 * Запросы данных: JSON с пределом времени (fetchJson), сезон и год, страницы и сбой каталога и объект api — каталог
 * Jikan через /proxy/jikan, тренд и закреплённые тайтлы AniList для карусели (слайды — heroSlide), данные AniList и
 * Shikimori о тайтле, поиск по-русски и запросы к серверу AsoPlay: /health и источники видео.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { BACKEND, JIKAN, errorPage } from "./base.js";
import { state } from "./state.js";

const ANILIST_DIRECT = "https://graphql.anilist.co";
const ANILIST = () => state.useProxy ? `${BACKEND}/proxy/anilist` : ANILIST_DIRECT;

// ---------- fetch helpers ----------
/** JSON по адресу с пределом времени timeout (по умолчанию 9 с); ответ не 2xx — ошибка с кодом в status, телом в
 *  body и секундами Retry-After в retryAfter (нет его — 0). Свой signal в opts заменяет сигнал таймера — тогда timeout
 *  не действует */
export async function fetchJson(url, opts = {}) {
  const { timeout = 9000, ...rest } = opts;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { ...rest, signal: rest.signal || ctl.signal });
    if (!r.ok) {
      const err = new Error(`${r.status}`);
      err.status = r.status;
      err.retryAfter = Number(r.headers?.get("retry-after")) || 0;
      try { err.body = await r.text(); } catch (_) {}
      throw err;
    }
    return await r.json();
  } finally { clearTimeout(t); }
}
const CATALOG_TIMEOUT = 30000; // Includes MAL rate limiting and local parser work.

export const season = () => { const m = new Date().getMonth() + 1; return m <= 3 ? "winter" : m <= 6 ? "spring" : m <= 9 ? "summer" : "fall"; };
export const SEASON_RU = { winter: "Зима", spring: "Весна", summer: "Лето", fall: "Осень" };
export const year = () => new Date().getFullYear();

const DATA = response => response.data;
// Мимо кеша браузера: ответы каталога он держит 5 минут, а живая сетка перечитывает их после правки панели
const FRESH = { cache: "no-cache" };

/** Данные каталога с /proxy/jikan по пути path с пределом CATALOG_TIMEOUT; select выбирает данные из ответа, нет их —
 *  ошибка; fresh — мимо кеша браузера */
async function loadCatalogData(path, select = DATA, fresh = false) {
  const response = await fetchJson(`${JIKAN()}${path}`, { timeout: CATALOG_TIMEOUT, ...(fresh ? FRESH : {}) });
  const data = select(response);
  if (data == null) throw new Error("Invalid catalog response");
  return data;
}

/** Страница каталога из ответа: data, pagination и truncated, если сервер дальше не листал; data не массив — ошибка */
function catalogPage(response) {
  if (!Array.isArray(response.data)) throw new Error("Invalid catalog response");
  // truncated — сервер дальше не листал (верх лет start_to режет наш каталог): «уточните запрос»
  return { data: response.data, pagination: response.pagination || {}, ...(response.truncated === true ? { truncated: true } : {}) };
}
/** Сбой каталога в контейнере: «Каталог временно недоступен», причина по ошибке — свой текст, неверные фильтры (400,
 *  422), поиск по-русски или иной сбой (5xx, таймаут, неверный ответ) — и кнопки «Повторить» и «Изменить фильтры»;
 *  контейнер уже снят со страницы — ничего */
export function renderCatalogFailure(container, error, russianSearch = false) {
  if (!container.isConnected) return;
  container.innerHTML = errorPage({
    title: "Каталог временно недоступен",
    message: error.catalogMessage || ([400, 422].includes(error.status)
      ? "Проверьте параметры поиска и фильтров. Источник не смог обработать этот запрос."
      : russianSearch
      ? "Сервис поиска по русским названиям не отвечает. Попробуйте оригинальное название или повторите позже."
      : "Не удалось загрузить данные каталога. Выбранные фильтры сохранены. Попробуйте ещё раз чуть позже."),
    action: { href: location.pathname + location.search, label: "Повторить" },
    secondary: { href: "/catalog", label: "Изменить фильтры" },
  });
}
/** Страница каталога по фильтрам params: /anime или текущий сезон (seasonal), по умолчанию 24 тайтла (params.limit
 *  меняет) и без 18+; sfw: "false" — все тайтлы (поиск, жанры, каталог), с жанром 12 «Хентай» или 49 «Эротика» — все
 *  всегда, иначе выдача пустая; пустые фильтры не уходят; fresh — мимо кеша браузера */
function loadCatalogPage(params = {}, seasonal = false, fresh = false) {
  const query = new URLSearchParams({ sfw: "true", limit: "24" });
  for (const [key, value] of Object.entries(params)) if (value !== "" && value != null) query.set(key, value);
  if (/(^|,)(12|49)(,|$)/.test(query.get("genres") || "")) query.set("sfw", "false");
  const path = seasonal ? `/seasons/${year()}/${season()}` : "/anime";
  return loadCatalogData(`${path}?${query}`, catalogPage, fresh);
}

// ---------- API ----------
// fresh у списков каталога и поиска — перечитывание живой сетки (js/app/live-grids.js)
export const api = {
  search: (q, lim = 24) => loadCatalogPage({ q, limit: lim, order_by: "popularity", sfw: "false" }).then(d => d.data),
  top: (lim = 18, fresh = false) => loadCatalogData(`/top/anime?limit=${lim}&filter=bypopularity`, DATA, fresh),
  season: (lim = 18, fresh = false) =>
    loadCatalogData(`/seasons/${year()}/${season()}?limit=${lim}&sfw=true`, DATA, fresh),
  details: id => loadCatalogData(`/anime/${id}/full`),
  characters: id => loadCatalogData(`/anime/${id}/characters`).catch(() => []),
  recommendations: id => loadCatalogData(`/anime/${id}/recommendations`).catch(() => []),
  byGenre: (g, l = 24, fresh = false) =>
    loadCatalogPage({ genres: g, limit: l, order_by: "popularity", sfw: "false" }, false, fresh).then(d => d.data),
  genres: () => loadCatalogData("/genres/anime"),
  movies: (lim = 24, page = 1) => loadCatalogPage({ type: "movie", order_by: "popularity", limit: lim, page }).then(d => d.data),
  random: () => loadCatalogData(`/random/anime?sfw=true&_=${Date.now()}`),
  catalog: (params, fresh = false) => loadCatalogPage(params, false, fresh),
  seasonNow: (params, fresh = false) => loadCatalogPage(params, true, fresh),
  topPaged: (page = 1) =>
    loadCatalogData(`/top/anime?limit=24&filter=bypopularity&page=${page}`, catalogPage),

  trendingRich: async (n = 8) => {
    try {
      const j = await fetchJson(ANILIST(), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: `query ($n:Int){ Page(perPage:$n){ media(type:ANIME, isAdult:false, sort:TRENDING_DESC, status_in:[RELEASING,FINISHED]){
            idMal title{romaji english native} coverImage{large extraLarge} bannerImage averageScore episodes format seasonYear genres description(asHtml:false)
          }}}`, variables: { n },
        }),
      });
      const seen = new Set();
      return (j.data?.Page?.media || [])
        .filter(m => m.idMal && m.bannerImage && !seen.has(m.idMal) && (seen.add(m.idMal), true))
        .map(heroSlide);
    } catch { return []; }
  },
  // Закреплённые в панели Anime Social — первыми в карусели, в её порядке. Широкого баннера у AniList
  // бывает нет — тогда фоном обложка. strict — сбой ошибкой, а не пустым списком (дочитывание живой карусели)
  pinnedRich: async (ids, strict = false) => {
    if (!ids.length) return [];
    try {
      const j = await fetchJson(ANILIST(), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: `query ($ids:[Int]){ Page(perPage:10){ media(type:ANIME, idMal_in:$ids){
            idMal title{romaji english native} coverImage{large extraLarge} bannerImage averageScore episodes format seasonYear genres description(asHtml:false)
          }}}`, variables: { ids: ids.slice(0, 10) },
        }),
      });
      const byId = new Map((j.data?.Page?.media || []).filter(m => m.idMal).map(m => [m.idMal, m]));
      return ids.map(id => byId.get(id)).filter(Boolean).map(m => ({ ...heroSlide(m), pinned: true }));
    } catch (e) { if (strict) throw e; return []; }
  },
  trending: (lim = 18, fresh = false) =>
    loadCatalogPage({ status: "airing", order_by: "popularity", limit: lim }, false, fresh).then(d => d.data),

  shiki: async id => { try { return await fetchJson(`${BACKEND}/shiki/anime/${id}`, { timeout: 6000 }); } catch { return null; } },
  shikiBatch: async ids => {
    const list = ids.filter(Boolean).slice(0, 50);
    if (!list.length) return {};
    try { return await fetchJson(`${BACKEND}/shiki/batch?ids=${list.join(",")}`, { timeout: 6000 }); } catch { return {}; }
  },
  // Поиск по-русски с фильтрами каталога: фильтрует и сортирует сервер (core/functions/catalog_ru.py)
  shikiSearch: async (q, lim = 24, page = 1, filters = {}, fresh = false) => {
    return fetchJson(
      `${BACKEND}/shiki/search?${new URLSearchParams({ q, limit: String(lim), page: String(page), ...filters })}`,
      { timeout: 15000, ...(fresh ? FRESH : {}) }
    );
  },
  anilistByMal: async id => {
    try {
      const j = await fetchJson(ANILIST(), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: `query($id:Int){Media(idMal:$id,type:ANIME){idMal title{romaji english native} synonyms bannerImage coverImage{extraLarge large} description(asHtml:false) tags{name} averageScore episodes format seasonYear genres status duration studios{nodes{name}}}}`,
          variables: { id },
        }),
        timeout: 6000,
      });
      return j.data?.Media || null;
    } catch { return null; }
  },
  /** Состояние сервера по /health за 1,5 с: ok, источники, остывающие (cooling), VPN и настройки сайта (site); не
   *  ответил — ok: false */
  async pingBackend() {
    try {
      const j = await fetchJson(`${BACKEND}/health`, { timeout: 1500 });
      return { ok: !!j.ok, sources: j.sources || [], cooling: j.cooling || [], vpn: !!j.vpn, site: j.site };
    } catch { return { ok: false, sources: [], cooling: [], vpn: false }; }
  },
  backendSearch: (q, s, yr, mal) => fetchJson(`${BACKEND}/src/search?q=${encodeURIComponent(q)}&source=${s}${yr ? `&year=${yr}` : ""}${mal ? `&mal_id=${mal}` : ""}`, { timeout: 12000 }),
  backendEpisodes: (k, s) => fetchJson(`${BACKEND}/src/episodes?key=${encodeURIComponent(k)}&source=${s}`, { timeout: 12000 }),
  backendSources: (k, s) => fetchJson(`${BACKEND}/src/dubs?key=${encodeURIComponent(k)}&source=${s}`, { timeout: 15000 }),
  backendVideos: (k, s) => fetchJson(`${BACKEND}/src/videos?key=${encodeURIComponent(k)}&source=${s}`, { timeout: 20000 }),
  // Разметка другой озвучки Kodik той же серии (#25 (ii)): ключ серии, адрес кадра и длина серии; срок сервера — 20 с
  kodikMarks: (k, url, d) => fetchJson(
    `${BACKEND}/player/kodik-marks?${new URLSearchParams({ key: k, url, d: String(d) })}`, { timeout: 25000 }),
};

/** Слайд карусели из тайтла AniList: mal_id, название, обложка, баннер, оценка по 10-балльной шкале, серии, формат,
 *  год, до четырёх жанров и описание без тегов */
function heroSlide(m) {
  return {
    mal_id: m.idMal,
    title: m.title.english || m.title.romaji,
    cover: m.coverImage.extraLarge || m.coverImage.large,
    banner: m.bannerImage || m.coverImage.extraLarge || m.coverImage.large,
    score: m.averageScore ? (m.averageScore / 10).toFixed(1) : null,
    episodes: m.episodes, type: m.format, year: m.seasonYear,
    genres: (m.genres || []).slice(0, 4),
    description: (m.description || "").replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, " ").trim(),
  };
}
