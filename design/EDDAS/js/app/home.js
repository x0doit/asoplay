/*
 * Главная: отметка раздела в навигации, раздел с подборкой и сама главная — карусель тренда и три подборки.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { setActiveSection } from "../shared/navigation.js";
import { $, esc, errorPage } from "./base.js";
import { api } from "./api.js";
import { renderGrid, renderSkeletons } from "./cards.js";
import { heroTimer, renderHeroCarousel } from "./hero.js";

// ---------- views: catalog family ----------
/** Раздел view отмечается в навигации (setActiveSection) */
export function setActiveNav(view) {
  setActiveSection(view);
}

/** Раздел главной: заголовок, ссылка на полный список и пустая сетка id для карточек */
function homeSection(id, title, href, linkLabel) {
  return `
    <section class="ed-panel home-section" aria-labelledby="${id}Title">
      <div class="ed-panel__head">
        <h2 class="section-head__title" id="${id}Title">${esc(title)}</h2>
        <a class="section-head__link" href="${href}">${esc(linkLabel)}</a>
      </div>
      <div class="ed-panel__body">
        <div class="ed-grid av-grid home-grid" id="${id}"></div>
      </div>
    </section>`;
}

/** Главная: карусель тренда и три подборки — топ по популярности, текущий сезон и «Сейчас смотрят», по 12 карточек;
 *  сбой подборки — её пустое состояние */
export async function viewHome() {
  setActiveNav("home");
  clearInterval(heroTimer);
  $("#outlet").innerHTML = `
    <div class="page-stack home">
      <h1 class="visually-hidden">AsoPlay — аниме онлайн</h1>
      <div id="avCarousel"></div>
      ${homeSection("topGrid", "Топ по популярности", "/top", "Весь топ")}
      ${homeSection("seasonGrid", "Текущий сезон", "/season", "Весь сезон")}
      ${homeSection("trendGrid", "Сейчас смотрят", "/trending", "Все онгоинги")}
    </div>`;
  renderHeroCarousel($("#avCarousel"));
  ["topGrid", "seasonGrid", "trendGrid"].forEach(id => renderSkeletons($(`#${id}`), 12));
  const sections = [
    [$("#topGrid"), () => api.top(18)],
    [$("#seasonGrid"), () => api.season(18)],
    [$("#trendGrid"), () => api.trending(18)],
  ];
  await Promise.all(sections.map(async ([container, load]) => {
    try {
      const data = await load();
      if (container.isConnected) renderGrid(container, data, 12);
    } catch {
      if (container.isConnected) {
        container.removeAttribute("aria-busy");
        container.innerHTML = errorPage({
          title: "Подборка временно недоступна",
          message: "Источник каталога не ответил. Обновите страницу чуть позже.",
          variant: "sad",
        });
      }
    }
  }));
}
