/*
 * Части страницы тайтла поверх каркаса: звёзды «Ваша оценка», полоса сезонов, данные Shikimori и AniList на странице,
 * персонажи и похожие тайтлы.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as site from "../shared/site.js";
import { imgUrl, $, $$, esc, errorPage } from "./base.js";
import { hasCyrillic, fitHeroTitle, cleanBBCode } from "./text.js";
import { state, rating, lightbox } from "./state.js";
import { placeCards } from "./cards.js";
import { liveGrid } from "./live-grids.js";

/** Звёзды «Ваша оценка» тайтла: десять кнопок с подсветкой под мышью, повторный клик снимает оценку; подпись —
 *  оценка, «Не оценено» или приглашение войти */
export function renderRatingStars(malId) {
  const box = $("#avRate");
  if (!box) return;
  const current = rating.get(malId);
  box.innerHTML = "";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Ваша оценка");
  for (let i = 1; i <= 10; i++) {
    const s = document.createElement("button");
    s.type = "button";
    s.className = "rate-star" + (i <= current ? " filled" : "");
    s.innerHTML = `<i class="fas fa-star" aria-hidden="true"></i>`;
    s.title = `Оценить на ${i}`;
    s.setAttribute("aria-label", `Оценить на ${i} из 10`);
    s.setAttribute("aria-pressed", String(i === current));
    s.addEventListener("mouseenter", () => {
      $$(".rate-star", box).forEach((el, idx) => el.classList.toggle("filled", idx < i));
    });
    s.addEventListener("mouseleave", () => {
      const c = rating.get(malId);
      $$(".rate-star", box).forEach((el, idx) => el.classList.toggle("filled", idx < c));
    });
    s.addEventListener("click", async () => {
      const v = i === current ? 0 : i;
      await rating.set(malId, v);
      renderRatingStars(malId);
    });
    box.appendChild(s);
  }
  const lbl = document.createElement("span");
  lbl.className = "rate-label";
  lbl.textContent = current ? `${current} из 10` : (state.user ? "Не оценено" : "Войдите, чтобы оценить");
  box.appendChild(lbl);
}

/** Полоса сезонов тайтла: цепочка «приквелы → сам тайтл → сиквелы» с подписью «N-й сезон», за ней — прочие связи MAL
 *  с русской подписью вида связи; связей нет — полоса скрыта */
export function renderSeasonsBar(currentAnime, relations) {
  const bar = $("#avSeasonsBar");
  if (!bar) return;
  if (!relations?.length) { bar.hidden = true; return; }
  // MAL writes relation types in either case ("Side story" and "Side Story"), so keys are lower case.
  const LABELS = {
    "side story": "Побочная история", "summary": "Пересказ",
    "alternative version": "Альтернативная версия", "parent story": "Основная история",
    "alternative setting": "Другой сеттинг", "full story": "Полная версия",
    "spin-off": "Спин-офф", "character": "Те же персонажи", "other": "Другое",
  };
  const relationLabel = (relation) => LABELS[String(relation || "").toLowerCase()] || relation;
  const preqs = relations.filter(r => /^prequel$/i.test(r.relation));
  const seqs = relations.filter(r => /^sequel$/i.test(r.relation));
  const others = relations.filter(r => !/^(prequel|sequel)$/i.test(r.relation));
  const chain = [
    ...preqs.map(r => ({ mal_id: r.mal_id, name: r.name })),
    { mal_id: currentAnime.mal_id, name: currentAnime.title_english || currentAnime.title, current: true },
    ...seqs.map(r => ({ mal_id: r.mal_id, name: r.name })),
  ];
  bar.hidden = false;
  bar.innerHTML = "";
  chain.forEach((it, i) => {
    const el = document.createElement(it.current ? "span" : "a");
    el.className = "season-tab" + (it.current ? " is-active" : "");
    if (it.current) el.setAttribute("aria-current", "page");
    else el.href = `/anime/${it.mal_id}/`;
    el.innerHTML = `<span class="season-lbl">${i + 1}-й сезон</span><span class="season-name">${esc(it.name)}</span>`;
    bar.appendChild(el);
  });
  others.forEach(r => {
    const el = document.createElement("a");
    el.className = "season-tab";
    el.href = `/anime/${r.mal_id}/`;
    el.innerHTML = `<span class="season-lbl">${esc(relationLabel(r.relation))}</span><span class="season-name">${esc(r.name)}</span>`;
    bar.appendChild(el);
  });
}

/** Данные Shikimori на странице тайтла: русское название и подзаголовок, описание без BB-кодов, а плееру — русские
 *  названия для поиска */
export function applyShiki(malId, a, shiki) {
  if (!shiki) return;
  if (shiki.russian) {
    const tEl = $("#avHeroTitle"); if (tEl) { tEl.textContent = shiki.russian; fitHeroTitle(tEl); }
    const sEl = $("#avHeroSub");
    const orig = a.title_english || a.title;
    if (sEl) sEl.textContent = [orig, a.title_japanese].filter(Boolean).join(", ");
  }
  const desc = cleanBBCode(shiki.description);
  if (desc) {
    const syn = $("#avSynopsis"); if (syn) syn.textContent = desc;
    const hd = $("#avHeroDesc"); if (hd) hd.textContent = desc.slice(0, 260) + (desc.length > 260 ? "…" : "");
  }
  if (state.current?.addTitles) {
    state.current.addTitles([shiki.russian, ...(shiki.synonyms || [])].filter(Boolean));
  }
}
/** Данные AniList на странице тайтла: баннер в шапке и описание, если своё не по-русски и пустое, заглушка или короче
 *  30 знаков */
export function applyAnilist(al) {
  if (!al) return;
  if (al.bannerImage) {
    const cover = $("#avHeroCover");
    const img = $("#avHeroCoverImg");
    if (cover && img) {
      img.onload = () => { cover.hidden = false; };
      img.onerror = () => { cover.hidden = true; };
      img.src = imgUrl(al.bannerImage);
    }
  }
  if (al.description) {
    const syn = $("#avSynopsis");
    const heroDesc = $("#avHeroDesc");
    const cur = syn ? syn.textContent.trim() : "";
    if (hasCyrillic(cur)) return;
    if (!cur || cur === "Описание не найдено" || cur.length < 30) {
      const clean = al.description.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, " ").trim();
      if (syn) syn.textContent = clean;
      if (heroDesc) heroDesc.textContent = clean.slice(0, 260) + (clean.length > 260 ? "…" : "");
    }
  }
}

/** Персонажи тайтла — до 12: картинка (открывается крупно), имя, роль по-русски и сэйю — японский голос или первый;
 *  нет — пустое состояние */
export function renderCharacters(chars) {
  const box = $("#avChars"); if (!box) return;
  if (!chars?.length) {
    box.innerHTML = errorPage({ title: "Персонажей пока нет", message: "MyAnimeList ещё не добавил персонажей этого тайтла.", icon: "fas fa-user-group" });
    return;
  }
  const ROLE_RU = { Main: "Главная роль", Supporting: "Второстепенная роль" };
  box.innerHTML = "";
  chars.slice(0, 12).forEach(c => {
    const el = document.createElement("div");
    el.className = "char";
    const va = (c.voice_actors || []).find(v => v.language === "Japanese") || c.voice_actors?.[0];
    const img = c.character?.images?.jpg?.image_url || "";
    el.innerHTML = `
      <button type="button" class="char-img" aria-label="Открыть изображение" ${img ? "" : "disabled"}>
        <i class="fas fa-user" aria-hidden="true"></i>${img ? `<img src="${imgUrl(img)}" loading="lazy" alt="" onerror="this.remove()">` : ""}
      </button>
      <div class="char-info">
        <div class="char-name">${esc(c.character?.name || "")}</div>
        <div class="char-role">${esc(ROLE_RU[c.role] || c.role || "")}</div>
        ${va ? `<div class="char-va">${esc(va.person?.name || "")}</div>` : ""}
      </div>`;
    if (img) $(".char-img", el).addEventListener("click", () => lightbox.open(img));
    box.appendChild(el);
  });
}
/** Похожие тайтлы MyAnimeList — до 12, кроме скрытых в панели, с названиями Shikimori; нет — пустое состояние, а
 *  плитки сервера (data-ssr-tiles) остаются, кроме скрытых. Правка скрытых в панели перерисовывает их из того же
 *  ответа, MyAnimeList заново не спрашивается (js/app/live-grids.js) */
export function renderRecommendations(recs) {
  const box = $("#avRecs"); if (!box) return;
  const server = box.hasAttribute("data-ssr-tiles") ? $$(".av-card", box) : [];
  const draw = () => {
    const shown = (recs || []).filter(r => !site.isHidden(r.entry?.mal_id));
    const kept = server.filter(card => !site.isHidden(card.dataset.mal));
    if (shown.length) {
      placeCards(box, shown.slice(0, 12).map(r => r.entry).filter(entry => entry?.mal_id).map(entry => ({
        mal_id: entry.mal_id,
        title: entry.title,
        images: { jpg: { large_image_url: entry.images?.jpg?.large_image_url || entry.images?.jpg?.image_url } },
      })));
    } else if (kept.length) {
      box.replaceChildren(...kept);
      box.removeAttribute("data-empty");
      placeCards(box, kept.map(card => ({ mal_id: Number(card.dataset.mal) })));
    } else if (!box.hasAttribute("data-empty")) {
      box.innerHTML = errorPage({ title: "Похожих тайтлов пока нет", message: "Рекомендации появятся, когда их добавят пользователи MyAnimeList.", icon: "fas fa-shapes" });
      box.setAttribute("data-empty", "");
    }
  };
  draw();
  liveGrid(box, { redraw: draw });
}
