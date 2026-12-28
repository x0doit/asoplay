/*
 * Карусель «Аниме в тренде» на главной: закреплённые в панели тайтлы и тренд AniList (слайды — js/app/hero-slides.js),
 * автопрокрутка, кнопки, клавиши, свайп и русские названия Shikimori. Правки панели (скрытые, 18+, закреплённые)
 * перестраивают открытую карусель из загруженного; новый закреплённый тайтл — один запрос всех закреплённых после
 * паузы (js/app/live-grids.js). Таймер автопрокрутки (heroTimer) читают главная и роутер.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as site from "../shared/site.js";
import { $, $$ } from "./base.js";
import { hasCyrillic, cleanBBCode } from "./text.js";
import { state } from "./state.js";
import { api } from "./api.js";
import { heroBadge, heroSlides, slideEl } from "./hero-slides.js";
import { liveHero } from "./live-grids.js";

// ---------- hero carousel ----------
export let heroTimer = null;

/** Карусель «Аниме в тренде» на главной, до 10 слайдов (heroSlides). Автопрокрутка раз в 6,5 с стоит при скрытой
 *  вкладке, мыши или пальце на карусели и фокусе внутри и выключена при «меньше движения» и при одном слайде; кнопки,
 *  клавиши, свайп и русские названия Shikimori; слайдов нет — карусели не видно */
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

  // Загруженное: закреплённые (ids — о каких спрашивали) и тренд; named — о ком спрашивали Shikimori, ru — их названия
  const raw = { ids: site.pinned(), pinned: [], trending: [], named: new Set(), ru: new Map() };
  [raw.pinned, raw.trending] = await Promise.all([
    api.pinnedRich(raw.ids).catch(() => []),
    api.trendingRich(8).catch(() => []),
  ]);
  if (!container.isConnected) return;
  const hero = $("#avHero", container);
  const sw = $("#avHeroSlides", container);
  const watch = $(".hero-watch", container);
  const counter = $(".hero-counter", container);
  const rendered = new Map();  // mal_id → элемент слайда: перестройка берёт тот же, с русским названием и описанием
  let slides = null;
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

  // Слайды next на месте: те же по порядку — ничего; иначе элементы по mal_id (новые — slideEl), подписи, текущий
  // слайд остаётся, если он есть, таймер — заново; слайдов нет — карусели не видно
  const show = next => {
    if (slides && next.length === slides.length && next.every((s, i) => s === slides[i])) return;
    const current = slides?.[idx]?.mal_id;
    const first = !rendered.size;
    slides = next;
    sw.replaceChildren(...slides.map((s, i) => {
      if (!rendered.has(s.mal_id)) rendered.set(s.mal_id, slideEl(s, first && i === 0));
      return rendered.get(s.mal_id);
    }));
    slides.forEach(s => { $(".hero-badge", rendered.get(s.mal_id)).textContent = heroBadge(slides, s); });
    hero.hidden = !slides.length;
    if (!slides.length) { clearInterval(heroTimer); return; }
    const at = slides.findIndex(s => s.mal_id === current);
    go(at >= 0 ? at : Math.min(idx, slides.length - 1));
    restartTimer();
  };
  show(heroSlides(raw));
  $(".hero-footer", container).hidden = false;

  // Enrichment must not hold back the first slide or its image request.
  // Названия — у всех загруженных с тем же mal_id, повторы по ним уходят (heroSlides); описания — показанным
  const enrich = async () => {
    const asked = slides.filter(s => !raw.named.has(s.mal_id));
    if (!asked.length) return;
    asked.forEach(s => raw.named.add(s.mal_id));
    const map = state.backendAvailable ? await api.shikiBatch(asked.map(s => s.mal_id)) : {};
    if (!container.isConnected) return;
    for (const s of asked) if (map?.[s.mal_id]?.russian) raw.ru.set(s.mal_id, map[s.mal_id].russian);
    for (const s of [...raw.pinned, ...raw.trending]) s.title = raw.ru.get(s.mal_id) || s.title;
    for (const [id, el] of rendered) {
      const title = $(".hero-title", el);
      if (raw.ru.has(id)) Object.assign(title, { textContent: raw.ru.get(id), title: raw.ru.get(id) });
    }
    show(heroSlides(raw));
    if (slides.length) go(idx);  // «Смотреть: …» — с русским названием
    slides.filter(s => asked.includes(s)).forEach(async s => {
      if (!s.description || hasCyrillic(s.description)) return;
      let ru = "";
      try {
        const shiki = await api.shiki(s.mal_id);
        const cleaned = cleanBBCode(shiki?.description || "");
        if (cleaned && hasCyrillic(cleaned)) ru = cleaned;
      } catch {}
      if (!ru || !container.isConnected) return;
      const p = rendered.get(s.mal_id)?.querySelector(".hero-desc");
      if (p) p.textContent = ru.slice(0, 280);
    });
  };
  enrich();

  // Правки панели: перестройка из загруженного. Новый закреплённый — все закреплённые одним запросом с тем же телом,
  // что при загрузке (одинаковые сервер склеивает); сбой — показанное остаётся. Новым слайдам — названия и описания
  const newPinned = () => site.pinned().some(id => !raw.ids.includes(id));
  liveHero(container, {
    redraw: () => { show(heroSlides(raw)); return newPinned() || slides.some(s => !raw.named.has(s.mal_id)); },
    load: async (fresh, isCurrent) => {
      if (newPinned()) {
        const ids = site.pinned();
        let pinned;
        try { pinned = await api.pinnedRich(ids, true); } catch { return; }
        if (!isCurrent()) return;
        pinned.forEach(s => { s.title = raw.ru.get(s.mal_id) || s.title; });
        Object.assign(raw, { ids, pinned });
        show(heroSlides(raw));
      }
      enrich();
    },
  });
}
