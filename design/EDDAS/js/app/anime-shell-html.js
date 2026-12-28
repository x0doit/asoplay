/*
 * Разметка каркаса страницы тайтла: одна функция собирает HTML шапки, плеера, списка серий и панелей «Описание»,
 * «Персонажи» и «Похожее» из данных тайтла и строк, которые готовит renderAnimeShell (anime-shell.js); привязки и
 * данные потом — там же.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as site from "../shared/site.js";
import { SHIKI_ORIGIN, imgUrl, esc, loadingBlock } from "./base.js";

/** Разметка каркаса тайтла a: шапка (постер, метки с 18+, названия, оценка, серии, длительность, жанры, начало
 *  описания, «Смотреть», трейлер, выбор списка, «В избранное», «Поделиться» (у скрытого тайтла его нет), ссылки на
 *  MyAnimeList, Shikimori и AniList), место блока друзей, строка о поддержке Anime Social, каркас плеера и списка
 *  серий («Поделиться» в подвале плеера и кнопки поверх видео (js/player/skip.js) скрыты, пока их не покажет
 *  плеер), панели «Описание» со сведениями, «Персонажи» с заглушками и «Похожее» */
export function animeShellHtml({
  a, poster, titleMain, titleOrig, synopsis, shortDesc, genres, trailerId, trailerButton, duration, externalLink,
  typeRu, statusChip, social,
}) {
  return `
    <div class="title-page">
    <section class="ed-panel title-hero${trailerId ? " has-trailer" : ""}" id="avHero" aria-labelledby="avHeroTitle">
      <div class="title-cover" id="avHeroCover" hidden><img alt="" id="avHeroCoverImg" decoding="async" /></div>
      <div class="title-hero__body">
        <button type="button" class="title-poster cinema-poster" aria-label="Открыть постер">
          <i class="fas fa-film" aria-hidden="true"></i>
          <img src="${imgUrl(poster)}" alt="" onerror="this.remove()" />
        </button>
        <div class="title-head">
          <div class="title-tags">
            ${a.type ? `<span>${esc(typeRu)}</span>` : ""}
            ${a.year ? `<span>${a.year}</span>` : ""}
            ${statusChip}
            ${site.isAdult(a.mal_id) ? `<span class="ed-status ed-status--danger title-adult" title="Только для взрослых">18+</span>` : ""}
          </div>
          <h1 class="title-name" id="avHeroTitle">${esc(titleMain)}</h1>
          <p class="title-original" id="avHeroSub">${esc([titleOrig, a.title_japanese].filter(Boolean).join(", "))}</p>
        </div>
        <div class="title-meta">
          <div class="title-stats">
            ${a.score ? `<span class="title-score"><i class="fas fa-star" aria-hidden="true"></i>${a.score}</span>` : ""}
            ${a.episodes ? `<span>${a.episodes} эп.</span>` : ""}
            ${duration ? `<span>${esc(duration)}</span>` : ""}
            ${genres ? `<span class="title-stats__genres">${genres}</span>` : ""}
          </div>
          <p class="title-desc" id="avHeroDesc">${esc(shortDesc)}</p>
        </div>
          <div class="title-actions">
            <button class="ed-btn ed-btn--primary" id="avCtaPlay" type="button"><i class="fas fa-play" aria-hidden="true"></i>Смотреть</button>
            ${trailerButton}
            <div class="list-picker" id="avListPicker">
              <button class="ed-btn ed-btn--secondary list-picker-trigger" id="avListPickerBtn" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="avListPickerPop">
                <i class="fas fa-list" aria-hidden="true"></i><span class="list-picker-label">В список</span><span class="ed-badge ed-badge--muted list-picker-auto" title="Статус выставлен автоматически" hidden>авто</span><i class="fas fa-chevron-down list-picker-chev" aria-hidden="true"></i>
              </button>
              <div class="ed-menu list-picker-pop" id="avListPickerPop" role="menu" hidden>
                <button type="button" class="ed-menu__item lp-option" data-status="watching" role="menuitemradio" aria-checked="false"><i class="fas fa-eye" aria-hidden="true"></i>Смотрю</button>
                <button type="button" class="ed-menu__item lp-option" data-status="planned" role="menuitemradio" aria-checked="false"><i class="fas fa-bookmark" aria-hidden="true"></i>В планах</button>
                <button type="button" class="ed-menu__item lp-option" data-status="completed" role="menuitemradio" aria-checked="false"><i class="fas fa-circle-check" aria-hidden="true"></i>Просмотрено</button>
                <button type="button" class="ed-menu__item lp-option" data-status="postponed" role="menuitemradio" aria-checked="false"><i class="fas fa-pause" aria-hidden="true"></i>Отложено</button>
                <button type="button" class="ed-menu__item lp-option" data-status="dropped" role="menuitemradio" aria-checked="false"><i class="fas fa-ban" aria-hidden="true"></i>Брошено</button>
                <div class="ed-menu__divider lp-clear-sep" role="separator"></div>
                <button type="button" class="ed-menu__item is-danger lp-option lp-clear" data-status="" role="menuitem"><i class="fas fa-xmark" aria-hidden="true"></i>Убрать из списков</button>
              </div>
            </div>
            <button class="ed-btn ed-btn--secondary" id="avFavBtn" type="button" aria-pressed="false">
              <i class="far fa-star fav-icon" aria-hidden="true"></i><span class="fav-label">В избранное</span>
            </button>
            <button class="ed-btn ed-btn--secondary" id="avRepostBtn" type="button"
              ${site.isHidden(a.mal_id) ? "hidden" : ""}>
              <i class="fas fa-share" aria-hidden="true"></i><span>Поделиться</span>
            </button>
          </div>
          <div class="title-links">
            ${a.url ? externalLink(a.url, "MyAnimeList") : ""}
            ${externalLink(`${SHIKI_ORIGIN}/animes?search=${encodeURIComponent(titleMain)}`, "Shikimori")}
            ${externalLink(`https://anilist.co/search/anime?search=${encodeURIComponent(titleMain)}`, "AniList")}
          </div>
        ${trailerId ? `
        <div class="cinema-trailer">
          <button class="ed-vcard__thumb cinema-trailer-preview" type="button" data-open-trailer aria-label="Смотреть трейлер" aria-haspopup="dialog">
            <img src="https://i.ytimg.com/vi/${trailerId}/hqdefault.jpg" alt="" width="480" height="360" decoding="async" />
            <span class="ed-vcard__play"></span>
          </button>
          <div class="ed-vcard__meta">Трейлер на YouTube</div>
        </div>` : ""}
      </div>
    </section>

    <section class="ed-panel title-friends" id="avTitleFriends" aria-labelledby="avTitleFriendsHead" hidden></section>

    <div class="ed-note av-support" role="note">
      <i class="fas fa-handshake" aria-hidden="true"></i>
      <div>AsoPlay работает при поддержке <a href="${esc(social.site_url || "https://animesocial.online")}" target="_blank" rel="noopener">${esc(social.site_name || "AnimeSocial")}</a> — первой социальной сети для анимешников.</div>
    </div>

    <div class="title-layout detail-grid">
      <div class="watch-main">
        ${trailerId ? `<div class="trailer-compact-action">${trailerButton}</div>` : ""}
        <nav class="seasons-bar" id="avSeasonsBar" aria-label="Сезоны и связанные тайтлы" hidden></nav>

        <section class="ed-panel sp-player" id="avPlayerCard" aria-label="Плеер">
          <div class="sp-head">
            <div class="sp-ep" id="avEpInfo"></div>
            <button class="ed-btn ed-btn--secondary ed-btn--sm sp-dub-trigger" id="avDubTrigger" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="avDubPop">
              <i class="fas fa-microphone" aria-hidden="true"></i><span class="sp-dub-label">Озвучка</span><i class="fas fa-chevron-down sp-dub-chev" aria-hidden="true"></i>
            </button>
          </div>

          <div class="sp-video">
            <div id="artplayer"></div>
            <div class="sp-skips" id="avSkips">
              <button class="sp-skip sp-skip--op" id="avSkipOp" type="button" hidden>
                <i class="fas fa-forward" aria-hidden="true"></i><span>Пропустить опенинг</span></button>
              <button class="sp-skip sp-skip--next" id="avSkipNext" type="button" hidden>
                <span>Следующая серия</span><i class="fas fa-forward-step" aria-hidden="true"></i></button>
            </div>
            <div class="player-overlay" id="avPlayerOverlay">
              <span class="ed-spinner spinner" aria-hidden="true"></span>
              <div id="avPlayerStatus">Ищем источники…</div>
            </div>
          </div>

          <div class="sp-foot">
            <div class="sp-prev-next">
              <button class="ed-btn ed-btn--ghost ed-btn--sm sp-nav" id="avPrevEp" type="button"><i class="fas fa-backward-step" aria-hidden="true"></i><span>Предыдущая</span></button>
              <button class="ed-btn ed-btn--ghost ed-btn--sm sp-nav" id="avNextEp" type="button"><span>Следующая</span><i class="fas fa-forward-step" aria-hidden="true"></i></button>
            </div>
            <div class="sp-tools">
              <button class="ed-btn ed-btn--ghost ed-btn--sm sp-report" id="avReportBtn" type="button" title="Сообщить модераторам, что видео не работает"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>Не работает</span></button>
              <button class="ed-btn ed-btn--ghost ed-btn--sm sp-repost" id="avRepostEpBtn" type="button" hidden>
                <i class="fas fa-share" aria-hidden="true"></i><span>Поделиться</span></button>
            </div>
            <label class="ed-switch sp-auto"><span>Автопереключение серий</span><input type="checkbox" role="switch" id="avAutoNext" /></label>
          </div>

          <div class="sp-dub-pop" id="avDubPop" hidden>
            <div class="sp-dub-scrim" data-dub-close></div>
            <div class="ed-menu sp-dub-panel" role="dialog" aria-label="Озвучка и субтитры">
              <div class="app-sheet__grip sp-dub-grip"></div>
              <div class="sp-dub-pop-inner" id="avDubTabs"></div>
            </div>
          </div>
        </section>
      </div>

      <aside class="ep-sidebar">
        <section class="ed-panel ep-panel" aria-labelledby="avEpTitle">
          <div class="ed-panel__head"><span id="avEpTitle">Эпизоды</span><span class="ep-count" id="avEpCount"></span></div>
          <div class="ed-panel__body">
            <div class="ed-search ep-search-wrap" hidden>
              <i class="ed-search__icon fas fa-search" aria-hidden="true"></i>
              <input type="search" class="ed-search__input ep-search" id="avEpSearch" placeholder="Номер или название" aria-label="Найти серию" />
            </div>
            <div class="episodes-list" id="avEpisodesList">${loadingBlock("Ищем источник…")}</div>
          </div>
        </section>
      </aside>

      <div class="detail-main">
        <section class="ed-panel" aria-labelledby="avAboutTitle">
          <div class="ed-panel__head"><span id="avAboutTitle">Описание</span></div>
          <div class="ed-panel__body info-body">
            <div class="prose synopsis" id="avSynopsis">${synopsis ? esc(synopsis) : `<span class="muted">Описания пока нет.</span>`}</div>
            <dl class="ed-kv content-main-info">
              ${a.status ? `<dt>Статус</dt><dd>${statusChip}</dd>` : ""}
              ${a.type ? `<dt>Тип</dt><dd>${esc(typeRu)}</dd>` : ""}
              ${a.year ? `<dt>Год</dt><dd>${a.year}</dd>` : ""}
              ${a.episodes ? `<dt>Серий</dt><dd>${a.episodes}</dd>` : ""}
              ${duration ? `<dt>Длительность</dt><dd>${esc(duration)}</dd>` : ""}
              ${a.rating ? `<dt>Возрастной рейтинг</dt><dd>${esc(a.rating)}</dd>` : ""}
              ${a.studios?.length ? `<dt>Студии</dt><dd>${a.studios.map(s => esc(s.name)).join(", ")}</dd>` : ""}
              ${genres ? `<dt>Жанры</dt><dd>${genres}</dd>` : ""}
              ${a.score ? `<dt>Оценка MyAnimeList</dt><dd><span class="title-score"><i class="fas fa-star" aria-hidden="true"></i>${a.score}</span> <span class="muted">${a.scored_by ? `${Number(a.scored_by).toLocaleString("ru-RU")} голосов` : ""}</span></dd>` : ""}
              <dt>Ваша оценка</dt><dd><span class="rate-block" id="avRate"></span></dd>
            </dl>
          </div>
        </section>

        <section class="ed-panel" aria-labelledby="avCharsTitle">
          <div class="ed-panel__head"><span id="avCharsTitle">Персонажи</span></div>
          <div class="ed-panel__body">
            <div class="chars-grid" id="avChars">
              ${Array.from({ length: 6 }).map(() => `<div class="char char-skeleton" aria-hidden="true"><span class="char-img"></span><span class="char-info"><span class="skeleton-line"></span><span class="skeleton-line is-short"></span></span></div>`).join("")}
            </div>
          </div>
        </section>

        <section class="ed-panel recs-panel" aria-labelledby="avRecsTitle">
          <div class="ed-panel__head"><span id="avRecsTitle">Похожее</span></div>
          <div class="ed-panel__body">
            <div class="ed-grid av-grid recs-grid" id="avRecs">${loadingBlock()}</div>
          </div>
        </section>
      </div>
    </div>
    </div>`;
}
