/*
 * Разметка страницы каталога: одна функция собирает HTML заголовка, строки поиска, панели фильтров и места выдачи с
 * пейджером из фильтров, которые разбирает viewCatalog (catalog.js); выдачу и привязки делает он же.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { esc, loadingBlock } from "./base.js";
import { year } from "./api.js";

/** Разметка каталога по фильтрам из адреса: заголовок title и кнопка «Фильтры», строка поиска (только в поиске,
 *  isSearch), панель — тип (кроме фильмов, typeFixed), статус, годы выхода, сортировка и «По возрастанию», жанры
 *  (пока загружаются) и «Только со всеми выбранными»; места для заметок, выдачи и пейджера */
export function catalogHtml({
  q, type, status, fromYear, toYear, genresAll, order, sort, isSearch, title, typeFixed,
}) {
  const option = (value, label, current) => `<option value="${value}" ${current === value ? "selected" : ""}>${label}</option>`;
  return `
    <div class="page-stack catalog">
      <div class="page-head">
        <h1 class="page-head__title" title="${esc(title)}">${esc(title)}</h1>
        <div class="page-head__actions">
          <button type="button" class="ed-btn ed-btn--secondary" id="filterToggle" aria-expanded="false" aria-controls="catalogFilter">
            <i class="fas fa-sliders" aria-hidden="true"></i>Фильтры<span class="ed-badge" id="filterCount" hidden></span>
          </button>
        </div>
      </div>
      ${isSearch ? `
        <form class="catalog-search" id="searchForm" role="search">
          <div class="ed-search">
            <i class="ed-search__icon fas fa-search" aria-hidden="true"></i>
            <input class="ed-search__input" id="sfQ" type="search" placeholder="Название аниме" value="${esc(q)}" autocomplete="off" aria-label="Название аниме" enterkeyhint="search" />
          </div>
          <button type="submit" class="ed-btn ed-btn--secondary">Найти</button>
        </form>` : ""}
      <section class="ed-panel catalog-filter" id="catalogFilter" aria-label="Фильтры" hidden>
        <div class="ed-panel__body ed-form">
          <div class="cf-grid">
            ${!typeFixed ? `
            <div class="ed-field">
              <label class="ed-field__label" for="cfType">Тип</label>
              <select class="ed-select" id="cfType">
                ${option("", "Любой", type)}${option("tv", "Сериал", type)}${option("movie", "Фильм", type)}
                ${option("ova", "OVA", type)}${option("ona", "ONA", type)}${option("special", "Спешл", type)}${option("music", "Клип", type)}
              </select>
            </div>` : ""}
            <div class="ed-field">
              <label class="ed-field__label" for="cfStatus">Статус</label>
              <select class="ed-select" id="cfStatus">
                ${option("", "Любой", status)}${option("airing", "Онгоинг", status)}${option("complete", "Вышло", status)}${option("upcoming", "Анонс", status)}
              </select>
            </div>
            <div class="ed-field">
              <span class="ed-field__label" id="cfYearLabel">Годы выхода</span>
              <div class="cf-year" role="group" aria-labelledby="cfYearLabel">
                <input class="ed-input" type="number" inputmode="numeric" id="cfFrom" placeholder="С" aria-label="С года" min="1960" max="${year() + 1}" value="${esc(fromYear)}" />
                <input class="ed-input" type="number" inputmode="numeric" id="cfTo" placeholder="По" aria-label="По год" min="1960" max="${year() + 1}" value="${esc(toYear)}" />
              </div>
            </div>
            <div class="ed-field">
              <label class="ed-field__label" for="cfOrder">Сортировка</label>
              <select class="ed-select" id="cfOrder">
                ${option("", "По умолчанию", order)}${option("popularity", "По популярности", order)}${option("score", "По рейтингу", order)}
                ${option("start_date", "По дате выхода", order)}${option("title", "По названию", order)}${option("episodes", "По количеству серий", order)}
              </select>
            </div>
          </div>
          <label class="ed-check"><input type="checkbox" id="cfSortAsc" ${sort === "asc" ? "checked" : ""} /><span class="ed-check__text">По возрастанию</span></label>
          <div class="ed-field">
            <span class="ed-field__label" id="cfGenresLabel">Жанры</span>
            <div class="cf-genres" id="cfGenres" role="group" aria-labelledby="cfGenresLabel">${loadingBlock("Загружаем жанры…")}</div>
          </div>
          <label class="ed-check"><input type="checkbox" id="cfGenresAll" ${genresAll ? "checked" : ""} /><span class="ed-check__text">Только аниме со всеми выбранными жанрами</span></label>
          <div class="ed-form__actions ed-form__actions--start">
            <button type="button" class="ed-btn ed-btn--primary" id="cfApply">Применить</button>
            <button type="button" class="ed-btn ed-btn--ghost" id="cfReset">Сбросить</button>
          </div>
        </div>
      </section>
      <section class="ed-panel catalog-results" aria-label="Результаты">
        <div class="ed-panel__body">
          <p class="cf-note" id="catalogNote" hidden></p>
          <div class="ed-grid av-grid catalog-grid" id="g"></div>
          <p class="cf-note" id="catalogMore" hidden></p>
          <nav class="pager" id="pager" aria-label="Страницы каталога"></nav>
        </div>
      </section>
    </div>`;
}
