/*
 * Карточки и сетка тайтлов: плитка с постером, карточка из ответа Jikan, русские названия и обложки Shikimori, отбор
 * настоящих тайтлов (без клипов, рекламы, промо-роликов и слишком коротких), сетка и заглушки на время загрузки.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { SHIKI_ORIGIN, JIKAN, imgUrl, $, $$, esc, errorPage } from "./base.js";
import { STATUS_RU, TYPE_RU, tr, parseEpDurationMin, dropTitleRepeats } from "./text.js";
import { state } from "./state.js";
import { api } from "./api.js";

// ---------- cards + grid ----------
/** Плитка с постером (ed-tile) с метками av-card, по которым её находят обогащение и списки: ссылка, постер,
 *  название, оценка, подпись и флажок */
function posterTile({ href, mal, poster, title, meta = "", score = null, flag = "" }) {
  return `
    <a class="ed-tile av-card" href="${esc(href)}" data-mal="${esc(String(mal))}">
      <span class="ed-tile__media av-card-img">
        <i class="fas fa-film" aria-hidden="true"></i>
        <img src="${esc(poster)}" loading="lazy" alt="${esc(title)}"
             onerror="this.dataset.broken='1';this.removeAttribute('src');" />
        ${score ? `<span class="tile-score"><i class="fas fa-star" aria-hidden="true"></i>${esc(String(score))}</span>` : ""}
        ${flag ? `<span class="tile-flag">${esc(flag)}</span>` : ""}
      </span>
      <span class="ed-tile__title av-card-title" title="${esc(title)}">${esc(title)}</span>
      ${meta ? `<span class="ed-tile__meta av-card-meta">${esc(meta)}</span>` : ""}
    </a>`;
}

/** Карточка тайтла из ответа Jikan: постер, название (русское, английское или исходное), тип, серии, год, оценка и
 *  флажок «Онгоинг» или «Анонс»; при наведении — заранее запрос /anime/{id}/full */
export function makeCard(a) {
  const poster = a.images?.jpg?.large_image_url || a.images?.jpg?.image_url || a.cover || "";
  const title = a._ru || a.title_english || a.title || "Без названия";
  const statusRu = tr(STATUS_RU, a.status || "");
  const meta = [];
  if (a.type) meta.push(tr(TYPE_RU, a.type));
  if (a.episodes) meta.push(`${a.episodes} эп.`);
  if (a.year || a.aired?.prop?.from?.year) meta.push(a.year || a.aired.prop.from.year);
  const holder = document.createElement("div");
  holder.innerHTML = posterTile({
    href: `/anime/${a.mal_id}/`, mal: a.mal_id, poster: poster ? imgUrl(poster) : "", title,
    meta: meta.join(", "), score: a.score,
    flag: statusRu === "Онгоинг" || statusRu === "Анонс" ? statusRu : "",
  });
  const link = holder.firstElementChild;
  let prefetched = false;
  const warm = () => {
    if (prefetched) return;
    prefetched = true;
    fetch(`${JIKAN()}/anime/${a.mal_id}/full`).catch(() => {});
  };
  link.addEventListener("mouseenter", warm, { once: true });
  link.addEventListener("touchstart", warm, { once: true, passive: true });
  return link;
}

/** Карточки контейнера по данным Shikimori (один запрос shikiBatch): русские названия и alt, обложка вместо пустой или
 *  битой; без сервера — ничего. Карточек не удаляет: удаление после отрисовки — это мелькание и сдвиг сетки. Повторы,
 *  которые видны только по русским названиям (названия Jikan у них разные), так и остаются */
export async function enrichWithShiki(container, list) {
  if (!state.backendAvailable) return;
  const ids = list.map(a => a.mal_id).filter(Boolean);
  if (!ids.length) return;
  const map = await api.shikiBatch(ids);
  $$(".av-card", container).forEach(c => {
    const id = c.dataset.mal;
    const entry = map?.[id];
    if (!entry) return;
    if (entry.russian) {
      const t = $(".av-card-title", c);
      if (t) { t.textContent = entry.russian; t.title = entry.russian; }
      const img = $(".av-card-img img", c);
      if (img) img.alt = entry.russian;
    }
    // Доливаем обложку, если её не было или она битая (пустой src / крестик
    // на сломанном домене). Shikimori image шлёт поле вида
    //   { original: "/system/animes/original/XXXX.jpg", preview: "...", "x96": "..." }
    // Превращаем в абсолютный URL; через /proxy/img — по правилам js/shared/images.js.
    const img = $(".av-card-img img", c);
    if (img) {
      const shikiImg = entry.image;
      const shikiPath = shikiImg?.preview || shikiImg?.original || shikiImg?.x96 || "";
      const shikiUrl = shikiPath
        ? (shikiPath.startsWith("http") ? shikiPath : SHIKI_ORIGIN + shikiPath)
        : "";
      const needReplace = !img.getAttribute("src")
                        || img.getAttribute("src") === ""
                        || img.dataset.broken === "1";
      if (shikiUrl && needReplace) {
        img.src = imgUrl(shikiUrl);
        img.dataset.broken = "";
      }
    }
  });
}

export const NON_ANIME_TYPES = new Set(["Music", "CM", "PV"]);
const MIN_EPISODE_DURATION = 8;
const MIN_MOVIE_DURATION = 40;

/** Тайтл ли это для выдачи: не клип, не реклама и не PV; серия не короче MIN_EPISODE_DURATION минут, фильм —
 *  MIN_MOVIE_DURATION, а в выдаче «Фильмы» (ctx movies) порог фильма действует для любого типа */
function _isRealAnime(a, ctx = "") {
  if (NON_ANIME_TYPES.has(a.type)) return false;
  const dur = parseEpDurationMin(a.duration);
  if (dur != null) {
    if (a.type === "Movie" || ctx === "movies") {
      if (dur < MIN_MOVIE_DURATION) return false;
    } else if (dur < MIN_EPISODE_DURATION) return false;
  }
  return true;
}

/** Сетка карточек в контейнере: только настоящие тайтлы с mal_id, без повторов по mal_id и по названиям Jikan — до
 *  отрисовки, не больше limit, затем названия Shikimori; пусто — пустое состояние для поиска или для подборки */
export function renderGrid(el, list, limit, ctx = "") {
  el.innerHTML = "";
  el.removeAttribute("aria-busy");
  const renderEmpty = () => {
    el.innerHTML = errorPage(ctx === "search" ? {
      title: "По вашему запросу ничего не найдено",
      message: "Попробуйте изменить название, убрать часть фильтров или поискать по другому критерию.",
      action: { href: "/catalog", label: "Сбросить фильтры" },
      secondary: { href: "/", label: "На главную" },
      variant: "confused",
    } : {
      title: "Здесь пока пусто",
      message: "Возможно, источник временно недоступен или под фильтры ничего не подошло.",
      action: { href: "/", label: "На главную" },
      variant: "empty",
    });
  };
  if (!list?.length) { renderEmpty(); return; }
  const seen = new Set();
  const unique = list.filter(a => {
    if (!_isRealAnime(a, ctx)) return false;
    if (!a.mal_id) return false;
    if (seen.has(a.mal_id)) return false;
    seen.add(a.mal_id);
    return true;
  });
  if (!unique.length) { renderEmpty(); return; }
  // Повторы по названиям Jikan («… Season 2» за первым сезоном) — в данных, до отрисовки, и только потом срез до limit:
  // нарисованная карточка больше не удаляется. Контейнер очищен выше, поэтому «виденные» — на эту отрисовку
  const distinct = dropTitleRepeats(unique);
  const sliced = limit ? distinct.slice(0, limit) : distinct;
  const frag = document.createDocumentFragment();
  sliced.forEach(a => frag.appendChild(makeCard(a)));
  el.appendChild(frag);
  enrichWithShiki(el, sliced);
}
/** Заглушки n карточек на время загрузки; контейнер помечен aria-busy */
export function renderSkeletons(el, n = 12) {
  el.innerHTML = Array.from({ length: n }, () =>
    `<div class="ed-tile tile-skeleton" aria-hidden="true"><span class="ed-tile__media"></span><span class="skeleton-line"></span><span class="skeleton-line is-short"></span></div>`
  ).join("");
  el.setAttribute("aria-busy", "true");
}
