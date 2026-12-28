/*
 * Слайды карусели главной: состав из загруженного — закреплённые в панели первыми, затем тренд AniList, без скрытых и
 * 18+, без повторов по названию, — подпись слайда и его разметка.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as site from "../shared/site.js";
import { imgUrl, esc } from "./base.js";
import { TYPE_RU, tr, trGenre, normTitle } from "./text.js";

/** Подпись слайда карусели: закреплённый — «Рекомендуем», остальные — место в тренде среди незакреплённых */
export function heroBadge(slides, slide) {
  return slide.pinned ? "Рекомендуем" : `${slides.filter(s => !s.pinned).indexOf(slide) + 1}-е место в тренде`;
}

/** Слайды из загруженного raw ({ pinned, trending }), до 10: закреплённые — первыми, в порядке панели, затем тренд;
 *  скрытые и 18+ убираются и у закреплённых; из слайдов с одним названием (normTitle) остаётся последний */
export function heroSlides(raw) {
  const byId = new Map(raw.pinned.map(s => [s.mal_id, s]));
  const pinned = site.pinned().map(id => byId.get(id)).filter(Boolean);
  const taken = new Set(pinned.map(s => s.mal_id));
  // Скрытые по жалобе правообладателя и 18+ в карусель не попадают
  const slides = [...pinned, ...raw.trending.filter(s => !taken.has(s.mal_id))]
    .filter(s => !site.isHidden(s.mal_id) && !site.isAdult(s.mal_id))
    .slice(0, 10);
  const last = new Map(slides.map((s, i) => [normTitle(s.title), i]));
  return slides.filter((s, i) => last.get(normTitle(s.title)) === i);
}

/** Элемент слайда s, подпись ставит карусель; first — первый слайд первого показа: его фон грузится сразу и первым */
export function slideEl(s, first) {
  const el = document.createElement("div");
  el.className = "hero-slide" + (first ? " active" : "");
  el.setAttribute("role", "group");
  el.setAttribute("aria-roledescription", "слайд");
  el.innerHTML = `
      <div class="hero-bg"><img src="${esc(imgUrl(s.banner))}" alt="" loading="${first ? "eager" : "lazy"}" fetchpriority="${first ? "high" : "low"}" decoding="async" /></div>
      <div class="hero-content">
        <span class="ed-status ed-status--brand hero-badge"></span>
        <h2 class="hero-title" title="${esc(s.title)}">${esc(s.title)}</h2>
        <div class="title-stats hero-stats">
          ${s.score ? `<span class="title-score"><i class="fas fa-star" aria-hidden="true"></i>${s.score}</span>` : ""}
          ${s.episodes ? `<span>${s.episodes} эп.</span>` : ""}
          ${s.type ? `<span>${tr(TYPE_RU, s.type)}</span>` : ""}
          ${s.year ? `<span>${s.year}</span>` : ""}
        </div>
        ${s.genres?.length ? `<p class="hero-genres">${esc(s.genres.map(trGenre).join(", "))}</p>` : ""}
        <p class="hero-desc">${esc(s.description).slice(0, 280)}</p>
      </div>`;
  return el;
}
