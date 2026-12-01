/*
 * Карусель «Аниме в тренде» на главной: закреплённые в панели тайтлы и тренд AniList, подпись слайда, автопрокрутка,
 * кнопки, клавиши, свайп и русские названия Shikimori. Таймер автопрокрутки (heroTimer) читают главная и роутер.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as site from "../shared/site.js";
import { imgUrl, $, $$, esc } from "./base.js";
import { TYPE_RU, tr, trGenre, hasCyrillic, normTitle, cleanBBCode } from "./text.js";
import { state } from "./state.js";
import { api } from "./api.js";

// ---------- hero carousel ----------
export let heroTimer = null;

/** Подпись слайда карусели: закреплённый — «Рекомендуем», остальные — место в тренде среди незакреплённых */
function heroBadge(slides, slide) {
  return slide.pinned ? "Рекомендуем" : `${slides.filter(s => !s.pinned).indexOf(slide) + 1}-е место в тренде`;
}
/** Карусель «Аниме в тренде» на главной, до 10 слайдов: закреплённые в панели — первыми, затем тренд AniList; скрытые
 *  и 18+ убираются и у закреплённых. Автопрокрутка раз в 6,5 с стоит при скрытой вкладке, мыши или пальце на карусели
 *  и фокусе внутри и выключена при «меньше движения» и при одном слайде; кнопки, клавиши, свайп и русские названия
 *  Shikimori */
export async function renderHeroCarousel(container) {
  container.innerHTML = `
    <section class="ed-panel hero-carousel" id="avHero" role="region" aria-roledescription="карусель" aria-label="Аниме в тренде">
      <div class="hero-slides" id="avHeroSlides"></div>
      <div class="hero-footer" hidden>
        <a class="ed-btn ed-btn--primary hero-watch"><i class="fas fa-play" aria-hidden="true"></i>Смотреть</a>
        <div class="hero-ctrl">
          <span class="hero-counter" role="status" aria-live="off"><b>1</b> из <span class="hero-total"></span></span>
          <button type="button" class="ed-iconbtn ed-iconbtn--tonal hero-nav prev" aria-label="Предыдущее аниме" title="Предыдущее аниме"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>
          <button type="button" class="ed-iconbtn ed-iconbtn--tonal hero-nav next" aria-label="Следующее аниме" title="Следующее аниме"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>
        </div>
      </div>
    </section>`;

  const pinnedIds = site.pinned();
  const [pinnedSlides, trending] = await Promise.all([
    api.pinnedRich(pinnedIds).catch(() => []),
    api.trendingRich(8).catch(() => []),
  ]);
  const taken = new Set(pinnedSlides.map(s => s.mal_id));
  // Скрытые по жалобе правообладателя и 18+ в карусель не попадают
  const slides = [...pinnedSlides, ...trending.filter(s => !taken.has(s.mal_id))]
    .filter(s => !site.isHidden(s.mal_id) && !site.isAdult(s.mal_id))
    .slice(0, 10);
  if (!container.isConnected) return;
  if (!slides.length) { container.innerHTML = ""; return; }
  const hero = $("#avHero", container);
  const sw = $("#avHeroSlides", container);
  const watch = $(".hero-watch", container);
  const counter = $(".hero-counter", container);
  const rendered = new Map();
  slides.forEach((s, i) => {
    const el = document.createElement("div");
    el.className = "hero-slide" + (i === 0 ? " active" : "");
    el.setAttribute("role", "group");
    el.setAttribute("aria-roledescription", "слайд");
    el.innerHTML = `
      <div class="hero-bg"><img src="${esc(imgUrl(s.banner))}" alt="" loading="${i === 0 ? "eager" : "lazy"}" fetchpriority="${i === 0 ? "high" : "low"}" decoding="async" /></div>
      <div class="hero-content">
        <span class="ed-status ed-status--brand hero-badge">${esc(heroBadge(slides, s))}</span>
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
    sw.appendChild(el);
    rendered.set(s.mal_id, { el });
  });

  let idx = 0;
  const go = n => {
    idx = (n + slides.length) % slides.length;
    $$(".hero-slide", container).forEach((el, i) => {
      el.classList.toggle("active", i === idx);
      el.inert = i !== idx;
      el.setAttribute("aria-hidden", String(i !== idx));
      el.setAttribute("aria-label", `${i + 1} из ${slides.length}`);
    });
    $("b", counter).textContent = String(idx + 1);
    $(".hero-total", counter).textContent = String(slides.length);
    counter.setAttribute("aria-label", `Аниме ${idx + 1} из ${slides.length}`);
    watch.href = `/anime/${slides[idx].mal_id}/`;
    watch.setAttribute("aria-label", `Смотреть: ${slides[idx].title}`);
    $(".hero-ctrl", container).hidden = slides.length < 2;
  };
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let hovering = false;
  let touch = null;
  const restartTimer = () => {
    clearInterval(heroTimer);
    if (slides.length < 2 || reducedMotion.matches) return;
    heroTimer = setInterval(() => {
      if (!container.isConnected) { clearInterval(heroTimer); return; }
      if (!document.hidden && !hovering && !touch && !hero.contains(document.activeElement)) go(idx + 1);
    }, 6500);
  };
  function goTo(n) { go(n); restartTimer(); }
  $(".hero-nav.prev", container).addEventListener("click", () => goTo(idx - 1));
  $(".hero-nav.next", container).addEventListener("click", () => goTo(idx + 1));
  hero.addEventListener("pointerenter", e => { if (e.pointerType === "mouse") hovering = true; });
  hero.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") hovering = false; });
  hero.addEventListener("keydown", e => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    goTo(idx + (e.key === "ArrowRight" ? 1 : -1));
  });
  hero.addEventListener("pointerdown", e => {
    if (e.pointerType !== "touch" || !e.isPrimary || e.target.closest("a, button")) return;
    touch = { id: e.pointerId, x: e.clientX, y: e.clientY };
    hero.setPointerCapture(e.pointerId);
  });
  hero.addEventListener("pointerup", e => {
    if (!touch || touch.id !== e.pointerId) return;
    const dx = e.clientX - touch.x;
    const dy = e.clientY - touch.y;
    touch = null;
    if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.5) goTo(idx + (dx < 0 ? 1 : -1));
  });
  hero.addEventListener("pointercancel", () => { touch = null; });
  hero.addEventListener("lostpointercapture", () => { touch = null; });
  go(0);
  restartTimer();
  $(".hero-footer", container).hidden = false;

  // Enrichment must not hold back the first slide or its image request.
  const applyTitles = (map) => {
    if (!container.isConnected) return;
    const activeSlide = slides[idx];
    slides.forEach(s => {
      const ru = map?.[s.mal_id]?.russian;
      if (ru) {
        s.title = ru;
        const title = $(".hero-title", rendered.get(s.mal_id).el);
        title.textContent = ru;
        title.title = ru;
      }
    });
    const seen = new Set();
    for (let i = slides.length - 1; i >= 0; i--) {
      const s = slides[i];
      const key = normTitle(s.title);
      if (seen.has(key)) {
        const { el } = rendered.get(s.mal_id);
        el.remove();
        rendered.delete(s.mal_id);
        slides.splice(i, 1);
      } else seen.add(key);
    }
    slides.forEach((s, i) => {
      const { el } = rendered.get(s.mal_id);
      $(".hero-badge", el).textContent = heroBadge(slides, s);
    });
    const activeIndex = slides.indexOf(activeSlide);
    go(activeIndex >= 0 ? activeIndex : Math.min(idx, slides.length - 1));
    restartTimer();
  };
  async function enrichSlides() {
    const map = state.backendAvailable ? await api.shikiBatch(slides.map(s => s.mal_id)) : {};
    if (!container.isConnected) return;
    applyTitles(map);
    slides.forEach(async s => {
      if (!s.description || hasCyrillic(s.description)) return;
      let ru = "";
      try {
        const shiki = await api.shiki(s.mal_id);
        const cleaned = cleanBBCode(shiki?.description || "");
        if (cleaned && hasCyrillic(cleaned)) ru = cleaned;
      } catch {}
      if (!ru || !container.isConnected) return;
      const slideEl = rendered.get(s.mal_id)?.el;
      const p = slideEl?.querySelector(".hero-desc");
      if (p) p.textContent = ru.slice(0, 280);
    });
  }
  enrichSlides();
}
