/*
 * Что нужно каталогу: жанры для фильтров (один запрос на страницу), заголовки видов каталога, тайтл Shikimori в виде
 * ответа Jikan, предел «любой из» жанров и фильтры по умолчанию для каждого вида.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { SHIKI_ORIGIN } from "./base.js";
import { season, year, api } from "./api.js";

// Список жанров — один запрос на всех: пока он в пути, второй вызов ждёт его же; сбой — пустой список, как было
let _genresPromise = null;
/** Жанры для фильтров — один запрос на страницу (api.genres), сбой — пустой список */
export function getGenres() {
  if (!_genresPromise) _genresPromise = api.genres().catch(() => []);
  return _genresPromise;
}

export const CATALOG_TITLES = {
  top: "Топ по популярности",
  season: null,
  trending: "Сейчас смотрят",
  movies: "Фильмы",
  search: "Каталог",
};

// ====== Shikimori → Jikan-shape ======
// Русскоязычный поиск идёт через Shikimori /api/animes. Его ответ не совместим
// с тем, что принимает makeCard()/_isRealAnime(), поэтому здесь мы нормализуем
// каждый объект под ожидаемую Jikan-структуру. Ничего больше — никакой бизнес-
// логики. Это чистый формат-адаптер.
const SHIKI_KIND_TO_JIKAN = {
  tv: "TV", movie: "Movie", ova: "OVA", ona: "ONA",
  special: "Special", tv_special: "TV Special",
  music: "Music", pv: "PV", cm: "CM",
};
/** Тайтл Shikimori в виде ответа Jikan, чтобы его рисовал тот же код карточек: mal_id, названия, тип, статус,
 *  длительность, серии, год, оценка и картинка; без id — null */
export function _shikiToJikan(a) {
  if (!a || !a.id) return null;
  const raw = a.image?.original || a.image?.preview || a.image?.x96 || "";
  const image_url = raw
    ? (raw.startsWith("http") ? raw : SHIKI_ORIGIN + raw)
    : "";
  const ru = (a.russian || "").trim();
  const en = (a.name || "").trim();
  const year = a.aired_on && /^\d{4}/.test(a.aired_on)
    ? Number(a.aired_on.slice(0, 4)) : null;
  const score = a.score ? Number(a.score) : null;
  return {
    mal_id: Number(a.id),
    title: ru || en,
    title_english: en,
    _ru: ru || undefined,
    type: SHIKI_KIND_TO_JIKAN[a.kind] || a.kind || "",
    status: { released: "Finished Airing", ongoing: "Currently Airing", anons: "Not yet aired" }[a.status] || "",
    duration: a.duration ? `${a.duration} min per ep` : "",
    episodes: a.episodes || null,
    year,
    score: score && !Number.isNaN(score) && score > 0 ? score : null,
    images: { jpg: { large_image_url: image_url, image_url } },
  };
}

// «Любой из» жанров — не больше стольких, как ANY_MAX у Shikimori (core/functions/catalog_ru.py)
export const ANY_GENRES_MAX = 3;

/** Фильтры каталога по умолчанию для вида kind: топ — по оценке от 7, сезон — даты текущего сезона по популярности,
 *  тренд — онгоинги от 6,5, фильмы — фильмы от 6,5, иначе — по популярности */
export function _catalogDefaults(kind) {
  if (kind === "top") return { order_by: "score", sort: "desc", min_score: "7" };
  if (kind === "season") {
    const ranges = { winter: ["01-01", "03-31"], spring: ["04-01", "06-30"], summer: ["07-01", "09-30"], fall: ["10-01", "12-31"] };
    const [f, t] = ranges[season()];
    return { start_date: `${year()}-${f}`, end_date: `${year()}-${t}`, order_by: "popularity" };
  }
  if (kind === "trending") return { order_by: "popularity", status: "airing", min_score: "6.5" };
  if (kind === "movies") return { type: "movie", order_by: "popularity", min_score: "6.5" };
  return { order_by: "popularity" };
}
