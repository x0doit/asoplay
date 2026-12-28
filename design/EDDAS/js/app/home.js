/*
 * Главная: отметка раздела в навигации, раздел с подборкой и сама главная — карусель тренда и три подборки. Подборки
 * живые: правки скрытых тайтлов в панели доходят до открытой главной (js/app/live-grids.js).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { setActiveSection } from "../shared/navigation.js";
import { $, esc, errorPage } from "./base.js";
import { api } from "./api.js";
import { renderGrid, renderSkeletons, serverTiles, adoptTiles } from "./cards.js";
import { heroTimer, renderHeroCarousel } from "./hero.js";
import { liveCards } from "./live-grids.js";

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
 *  плитки разметки сервера (data-ssr="home") встают в подборки вместо заглушек и при сбое остаются; сбой подборки —
 *  её пустое состояние, сбой перечитывания — показанное остаётся */
export async function viewHome() {
  setActiveNav("home");
  clearInterval(heroTimer);
  const grids = ["topGrid", "seasonGrid", "trendGrid"];
  const server = grids.map(id => serverTiles("home", `#${id}`));
  $("#outlet").innerHTML = `
    <div class="page-stack home">
      <h1 class="visually-hidden">AsoPlay — аниме онлайн</h1>
      <div id="avCarousel"></div>
      ${homeSection("topGrid", "Топ по популярности", "/top", "Весь топ")}
      ${homeSection("seasonGrid", "Текущий сезон", "/season", "Весь сезон")}
      ${homeSection("trendGrid", "Сейчас смотрят", "/trending", "Все онгоинги")}
    </div>`;
  renderHeroCarousel($("#avCarousel"));
  grids.forEach((id, i) => adoptTiles($(`#${id}`), server[i]) || renderSkeletons($(`#${id}`), 12));
  const sections = [
    [$("#topGrid"), fresh => api.top(18, fresh)],
    [$("#seasonGrid"), fresh => api.season(18, fresh)],
    [$("#trendGrid"), fresh => api.trending(18, fresh)],
  ];
  await Promise.all(sections.map(([container, read]) => liveCards(container, {
    read,
    draw: data => renderGrid(container, data, 12),
    fail: () => {
      container.removeAttribute("aria-busy");
      if (container.hasAttribute("data-ssr-tiles")) return;  // плитки сервера остаются
      container.innerHTML = errorPage({
        title: "Подборка временно недоступна",
        message: "Источник каталога не ответил. Обновите страницу чуть позже.",
        variant: "sad",
      });
    },
  })));
}
