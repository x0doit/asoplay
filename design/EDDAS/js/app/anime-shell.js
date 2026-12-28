/*
 * Каркас страницы тайтла: шапка, место блока друзей, каркас плеера, список серий и панели «Описание», «Персонажи» и
 * «Похожее»; затем привязки шапки, оценка и полоса сезонов.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";
import { getTrailerId, bindTrailer } from "./trailer.js";
import { $, esc } from "./base.js";
import { STATUS_RU, TYPE_RU, tr, trGenre, genreSlug, GENRE_IDS, fitHeroTitle } from "./text.js";
import { state, favs, lightbox } from "./state.js";
import { animeShellHtml } from "./anime-shell-html.js";
import { renderRatingStars, renderSeasonsBar } from "./anime-extras.js";

/** Жанр в каркасе: ссылка на его страницу, а без номера — текст (как genre_link сервера) */
function genreLink(name) {
  const id = Object.prototype.hasOwnProperty.call(GENRE_IDS, name) ? GENRE_IDS[name] : 0, text = esc(trGenre(name));
  return id ? `<a class="genre-link" href="/genre/${id}/${genreSlug(name)}">${text}</a>` : text;
}

/** Каркас страницы тайтла: шапка (постер, названия, описание, трейлер, «Смотреть», «В избранное», «Поделиться»,
 *  выбор списка), место блока друзей, каркас плеера (озвучка, видео, «Предыдущая» и «Следующая», «Не работает»,
 *  «Поделиться», автопереключение серий), список серий и панели «Описание» со сведениями, «Персонажи» и «Похожее»;
 *  затем привязки шапки, оценка и полоса сезонов; возвращает уборку подписок */
export function renderAnimeShell({ a, banner, poster, titleMain, titleOrig, synopsis }) {
  const cleanup = [];
  const shortDesc = synopsis.slice(0, 260) + (synopsis.length > 260 ? "…" : "");
  const genres = (a.genres || []).concat(a.themes || []).map(g => genreLink(g.name)).join(", ");
  const trailerId = getTrailerId(a.trailer);
  const trailerButton = trailerId ? `<button class="ed-btn ed-btn--secondary cinema-trailer-action" type="button" data-open-trailer aria-haspopup="dialog"><i class="fab fa-youtube" aria-hidden="true"></i>Трейлер</button>` : "";
  const duration = a.duration && a.duration !== "Unknown" ? a.duration.replace("per ep", "/эп.").replace("min", "мин").replace(/\s*\/\s*/, " / ").replace(/\.$/, "") : "";
  const externalLink = (href, label) => `<a href="${esc(href)}" target="_blank" rel="noopener" class="ed-btn ed-btn--ghost ed-btn--sm">${label}<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>`;
  const seasons = (a.relations || []).filter(r =>
    /Sequel|Prequel|Side story|Parent story|Alternative version|Summary/i.test(r.relation)
  ).flatMap(r => r.entry.filter(e => e.type === "anime").map(e => ({ ...e, relation: r.relation })));

  const statusRu = tr(STATUS_RU, a.status || "");
  const typeRu = tr(TYPE_RU, a.type || "");
  const statusTone = statusRu === "Онгоинг" ? "ed-status--brand" : statusRu === "Вышло" ? "ed-status--success" : statusRu === "Анонс" ? "ed-status--warning" : "";
  const statusChip = statusRu ? `<span class="ed-status ${statusTone}">${esc(statusRu)}</span>` : "";
  const social = state.social || {};

  $("#outlet").innerHTML = animeShellHtml({
    a, poster, titleMain, titleOrig, synopsis, shortDesc, genres, trailerId, trailerButton, duration, externalLink,
    typeRu, statusChip, social,
  });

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
  // Своя оценка или прогресс сменились в другой вкладке или перечитаны после обрыва связи (account/live-personal.js):
  // звёзды — заново, серии — заново с сервера (плеер, js/player/episode-rows.js; играющий плеер пропускает)
  const onPersonal = (e) => {
    const { what, mal_id: id } = e.detail || {};
    const here = Number(id) === Number(malId), p = state.current;
    if (what === "all" || (what === "rating" && here)) renderRatingStars(malId);
    const watch = what === "all" || what === "watch_cleared" || (what === "watch" && here);
    if (watch && Number(p?.malId) === Number(malId)) p._rereadEpisodeProgress?.();
  };
  document.addEventListener("av:personal-updated", onPersonal);
  cleanup.push(() => document.removeEventListener("av:personal-updated", onPersonal));

  favBtn?.addEventListener("click", async () => {
    const curTitle = ($("#avHeroTitle")?.textContent || titleMain || "").trim();
    await favs.toggle(malId, { title: curTitle, cover: poster });
    paintFav();
  });
  $("#avRepostBtn")?.addEventListener("click", () => account.openRepost({ malId }));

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
      // Видимая ширина: прямоугольник корня — без жёлоба полосы прокрутки (у html нет полей и ширины)
      const vw = document.documentElement.getBoundingClientRect().width;
      pickerPop.style.left = `${Math.max(edge, Math.min(r.left, vw - w - edge))}px`;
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
