/*
 * Каркас страницы тайтла: шапка, место блока друзей, каркас плеера, список серий и панели «Описание», «Персонажи» и
 * «Похожее»; затем привязки шапки, оценка и полоса сезонов.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";
import * as site from "../shared/site.js";
import { getTrailerId, bindTrailer } from "./trailer.js";
import { SHIKI_ORIGIN, imgUrl, $, esc, loadingBlock } from "./base.js";
import { STATUS_RU, TYPE_RU, tr, trGenre, fitHeroTitle } from "./text.js";
import { state, favs, lightbox } from "./state.js";
import { renderRatingStars, renderSeasonsBar } from "./anime-extras.js";

/** Каркас страницы тайтла: шапка (постер, названия, описание, трейлер, «Смотреть», «В избранное», выбор списка),
 *  место блока друзей, каркас плеера (озвучка, видео, «Предыдущая» и «Следующая», «Не работает», автопереключение
 *  серий), список серий и панели «Описание» со сведениями, «Персонажи» и «Похожее»; затем привязки шапки, оценка и
 *  полоса сезонов; возвращает уборку подписок */
export function renderAnimeShell({ a, banner, poster, titleMain, titleOrig, synopsis }) {
  const cleanup = [];
  const shortDesc = synopsis.slice(0, 260) + (synopsis.length > 260 ? "…" : "");
  const genres = (a.genres || []).concat(a.themes || []).map(g => esc(trGenre(g.name))).join(", ");
  const trailerId = getTrailerId(a.trailer);
  const trailerButton = trailerId ? `<button class="ed-btn ed-btn--secondary cinema-trailer-action" type="button" data-open-trailer aria-haspopup="dialog"><i class="fab fa-youtube" aria-hidden="true"></i>Трейлер</button>` : "";
  const duration = a.duration ? a.duration.replace("per ep", "/эп.").replace("min", "мин").replace(/\s*\/\s*/, " / ").replace(/\.$/, "") : "";
  const externalLink = (href, label) => `<a href="${esc(href)}" target="_blank" rel="noopener" class="ed-btn ed-btn--ghost ed-btn--sm">${label}<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>`;
  const seasons = (a.relations || []).filter(r =>
    /Sequel|Prequel|Side story|Parent story|Alternative version|Summary/i.test(r.relation)
  ).flatMap(r => r.entry.filter(e => e.type === "anime").map(e => ({ ...e, relation: r.relation })));

  const statusRu = tr(STATUS_RU, a.status || "");
  const typeRu = tr(TYPE_RU, a.type || "");
  const statusTone = statusRu === "Онгоинг" ? "ed-status--brand" : statusRu === "Вышло" ? "ed-status--success" : statusRu === "Анонс" ? "ed-status--warning" : "";
  const statusChip = statusRu ? `<span class="ed-status ${statusTone}">${esc(statusRu)}</span>` : "";
  const social = state.social || {};

  $("#outlet").innerHTML = `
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
            <button class="ed-btn ed-btn--ghost ed-btn--sm sp-report" id="avReportBtn" type="button" title="Сообщить модераторам, что видео не работает"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>Не работает</span></button>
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

  fitHeroTitle($("#avHeroTitle"));
  cleanup.push(bindTrailer($("#outlet"), trailerId, () => $("#avHeroTitle")?.textContent || titleMain));

  $("#avCtaPlay")?.addEventListener("click", () => $("#avPlayerCard").scrollIntoView({ behavior: "smooth", block: "start" }));

  const pstr = $(".cinema-poster");
  if (pstr) pstr.addEventListener("click", () => lightbox.open(poster));

  const malId = a.mal_id;
  const pickerLabel = { watching: "Смотрю", planned: "В планах", completed: "Просмотрено", postponed: "Отложено", dropped: "Брошено" };

  const favBtn = $("#avFavBtn");
  const picker = $("#avListPicker");
  const pickerBtn = $("#avListPickerBtn");
  const pickerPop = $("#avListPickerPop");

  const paintFav = () => {
    if (!favBtn) return;
    const isFav = favs.has(malId);
    favBtn.classList.toggle("is-fav", isFav);
    favBtn.setAttribute("aria-pressed", isFav ? "true" : "false");
    favBtn.querySelector(".fav-label").textContent = isFav ? "В избранном" : "В избранное";
    const icon = favBtn.querySelector(".fav-icon");
    if (icon) icon.className = `${isFav ? "fas" : "far"} fa-star fav-icon`;
  };
  const paintPicker = () => {
    if (!picker) return;
    const entry = account.store.getListEntry(malId);
    const status = entry?.status || null;
    const auto = entry?.status_source === "auto";
    const label = $(".list-picker-label", picker);
    if (label) label.textContent = status ? pickerLabel[status] : "В список";
    picker.classList.toggle("has-status", !!status);
    picker.classList.toggle("auto", !!auto);
    const autoBadge = $(".list-picker-auto", picker);
    if (autoBadge) autoBadge.hidden = !(status && auto);
    [...pickerPop.querySelectorAll(".lp-option")].forEach(el => {
      const on = el.dataset.status === (status || "");
      el.classList.toggle("is-active", on);
      if (el.getAttribute("role") === "menuitemradio") el.setAttribute("aria-checked", String(on));
    });
    // "Убрать из списков" and its divider only make sense for a title that is in a list.
    pickerPop.querySelector(".lp-clear").hidden = !status;
    pickerPop.querySelector(".lp-clear-sep").hidden = !status;
  };
  paintFav();
  paintPicker();

  // Авто-правила на сервере (watching через 10 мин, completed на последней
  // серии, dropped через 30 дней) меняют статус без действий пользователя.
  // sendProgressEvent рассылает `av:list-updated` — ловим и перекрашиваем
  // picker/favBtn, чтобы видимое состояние «Смотрю → Просмотрено» менялось
  // без перезагрузки. Cleanup возвращается наружу и вызывается из Player.destroy().
  const onListUpdated = (e) => {
    const detail = e.detail || {};
    if (Number(detail.mal_id) !== Number(malId)) return;
    paintPicker();
    paintFav();
  };
  window.addEventListener("av:list-updated", onListUpdated);
  cleanup.push(() => window.removeEventListener("av:list-updated", onListUpdated));

  favBtn?.addEventListener("click", async () => {
    const curTitle = ($("#avHeroTitle")?.textContent || titleMain || "").trim();
    await favs.toggle(malId, { title: curTitle, cover: poster });
    paintFav();
  });

  // list picker — open/close + status selection.
  // Дропдаун обязан жить во `fixed`-позиции: родитель .cinema-hero
  // имеет overflow:hidden для клиппинга баннера, и absolute-меню в нём
  // обрезается следующим блоком. Поэтому считаем координаты от триггера.
  if (picker && pickerBtn && pickerPop) {
    // Under the button, or above it when the bottom of the screen has no room; never past the right edge.
    const position = () => {
      const r = pickerBtn.getBoundingClientRect();
      const gap = 6, edge = 8;
      pickerPop.style.position = "fixed";
      pickerPop.style.minWidth = `${Math.max(r.width, 220)}px`;
      const w = pickerPop.offsetWidth, h = pickerPop.offsetHeight;
      const fitsBelow = r.bottom + gap + h <= window.innerHeight - edge;
      const fitsAbove = r.top - gap - h >= edge;
      pickerPop.style.top = `${fitsBelow || !fitsAbove ? r.bottom + gap : r.top - gap - h}px`;
      pickerPop.style.left = `${Math.max(edge, Math.min(r.left, window.innerWidth - w - edge))}px`;
    };
    const setOpen = (on) => {
      pickerPop.hidden = !on;
      pickerBtn.classList.toggle("open", on);
      pickerBtn.setAttribute("aria-expanded", on ? "true" : "false");
      if (on) position();
    };
    pickerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setOpen(pickerPop.hidden);
    });
    const outsideClose = (e) => {
      if (pickerPop.hidden) return;
      if (!picker.contains(e.target) && !pickerPop.contains(e.target)) setOpen(false);
    };
    const onScroll = () => { if (!pickerPop.hidden) position(); };
    const onResize = () => { if (!pickerPop.hidden) position(); };
    const onKeydown = (e) => { if (e.key === "Escape" && !pickerPop.hidden) setOpen(false); };
    document.addEventListener("click", outsideClose);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    document.addEventListener("keydown", onKeydown);
    cleanup.push(() => document.removeEventListener("click", outsideClose));
    cleanup.push(() => window.removeEventListener("scroll", onScroll, true));
    cleanup.push(() => window.removeEventListener("resize", onResize));
    cleanup.push(() => document.removeEventListener("keydown", onKeydown));
    [...pickerPop.querySelectorAll(".lp-option")].forEach(el => {
      el.addEventListener("click", async () => {
        const status = el.dataset.status || null;
        const curTitle = ($("#avHeroTitle")?.textContent || titleMain || "").trim();
        await account.store.setListStatus(malId, status, { title: curTitle, cover: poster });
        paintPicker();
        setOpen(false);
      });
    });
  }

  renderRatingStars(malId);

  renderSeasonsBar(a, seasons);
  return () => {
    for (const dispose of cleanup.splice(0)) {
      try { dispose(); } catch (_) {}
    }
  };
}
