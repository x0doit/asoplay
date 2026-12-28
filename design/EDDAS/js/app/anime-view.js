/*
 * Страница тайтла: сведения и данные тайтла, каркас страницы, плеер и его запуск, данные Shikimori и AniList,
 * персонажи и похожие тайтлы.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";
import * as site from "../shared/site.js";
import { $, esc, uniq, errorPage, loadingBlock } from "./base.js";
import { state } from "./state.js";
import { api } from "./api.js";
import { setActiveNav } from "./home.js";
import { renderAnimeShell } from "./anime-shell.js";
import { applyShiki, applyAnilist, renderCharacters, renderRecommendations } from "./anime-extras.js";
import { serverTiles, adoptTiles } from "./cards.js";
import { hasCyrillic } from "./text.js";
import { routeVersion } from "./route.js";
import { Player } from "../player/player.js";

/** Страница тайтла malId: строка загрузки (каркас сервера этого тайтла, data-ssr, остаётся без неё, а его плитки
 *  «Похожего» переходят в новый каркас); данные тайтла, которые сервер вписал в страницу (#av-preload), берутся,
 *  а элемент убирается (_consumeSSRPreload); сведения Jikan, данные Shikimori и AniList, персонажи и похожие
 *  запрашиваются разом. Сведения не пришли: не 404, а данные сервера есть — тайтл из них (_animeFromSSR), как ниже;
 *  404 — «Этот идентификатор удалён в MyAnimeList», а если в адресе был slug — поиск по нему и предложение перейти
 *  на найденный тайтл (с русским названием Shikimori); иначе «Не удалось загрузить аниме» (с кодом 5xx, если он
 *  есть) и «Повторить». Пришли — каркас страницы (renderAnimeShell; русские название и описание сервера английские
 *  Jikan не заменяют) и плеер с названиями тайтла (английским, исходным, японским) и синонимами: уборка каркаса —
 *  у плеера, флаги панели (скрыт, 18+), с которыми страница открылась, — чтобы правка в панели перестроила её
 *  сразу; плеер — текущий и запускается; блок друзей. Затем, пока плеер на странице: Shikimori — русские данные и
 *  новые названия плееру, AniList — баннер и описание, персонажи и похожие — в свои панели. Сменили страницу, пока
 *  ждали сведений, — ничего не рисует */
export async function viewAnime(malId) {
  const route = routeVersion;
  setActiveNav(null);
  if (!$(`#outlet > [data-ssr="anime:${malId}"]`)) $("#outlet").innerHTML = loadingBlock("Загружаем аниме…");

  const ssr = _consumeSSRPreload(malId);
  const jikanP = api.details(malId);
  const shikiP = api.shiki(malId).catch(() => null);
  const anilistP = api.anilistByMal(malId).catch(() => null);
  const charsP = api.characters(malId).catch(() => []);
  const recsP = api.recommendations(malId).catch(() => []);

  let a;
  try { a = await jikanP; }
  catch (e) {
    if (route !== routeVersion) return;
    const msg = String(e.message || "");
    if (ssr && !msg.includes("404")) {
      a = _animeFromSSR(ssr);
    } else if (msg.includes("404")) {
      // MAL ID может быть удалён (например, /anime/2 — обычный тестовый id,
      // у которого в MyAnimeList давно ничего нет). Если в URL был slug, пробуем
      // поиском подобрать реальный тайтл и предлагаем перейти на него.
      const slugMatch = /^\/anime\/(\d+)(?:-([a-z0-9-]+))?/.exec(location.pathname);
      const slug = slugMatch?.[2] || "";
      let suggest = null;
      if (slug) {
        const q = slug.replace(/-/g, " ").trim();
        if (q.length >= 2) {
          try {
            const rs = await api.search(q, 3);
            const best = (rs || []).find(x => x?.mal_id && x.mal_id !== malId);
            if (best) suggest = best;
          } catch (_) {}
        }
      }
      const ru = suggest ? (await api.shikiBatch([suggest.mal_id]).catch(() => ({})))?.[suggest.mal_id]?.russian : null;
      const suggestedTitle = ru || suggest?.title_english || suggest?.title || "";
      if (route !== routeVersion) return;
      $("#outlet").innerHTML = errorPage({
        code: "404",
        title: "Этот идентификатор удалён в MyAnimeList",
        message: suggest
          ? `Похоже, вы искали «${esc(suggestedTitle)}». Запись #${malId} в MyAnimeList больше не существует.`
          : `Запись с идентификатором ${malId} отсутствует в MyAnimeList — возможно, она была удалена или перенесена. Попробуйте поиск по названию.`,
        action: suggest
          ? { href: `/anime/${suggest.mal_id}/`, label: `Открыть «${suggestedTitle}»` }
          : { href: "/catalog", label: "Поиск по названию" },
        secondary: { href: "/", label: "На главную" },
        variant: "confused",
      });
    } else {
      const is5xx = /\b(5\d\d)\b/.test(msg);
      $("#outlet").innerHTML = errorPage({
        code: is5xx ? (msg.match(/\b(5\d\d)\b/) || [])[1] : "",
        title: "Не удалось загрузить аниме",
        message: is5xx
          ? "Не удалось получить данные MyAnimeList. Попробуйте повторить запрос чуть позже."
          : "Не удалось получить данные об аниме. Проверьте соединение и повторите попытку.",
        action: { href: `/anime/${malId}/`, label: "Повторить" },
        secondary: { href: "/", label: "На главную" },
      });
    }
    if (!a) return;
  }

  if (route !== routeVersion) return;
  const poster = a.images?.jpg?.large_image_url || a.images?.jpg?.image_url || "";
  const titleEn = a.title_english || a.title;
  // Русское название сервера — главным, английское — под ним, как потом у Shikimori (applyShiki)
  const titleRu = ssr?.title_ru || "";
  const synopsis = hasCyrillic(ssr?.synopsis) ? ssr.synopsis.trim() : (a.synopsis || "").replace(/\[.*?\]/g, "").trim();

  const tiles = serverTiles(`anime:${malId}`, "#avRecs");
  const shellCleanup = renderAnimeShell({ a, banner: poster, poster, titleMain: titleRu || titleEn, titleOrig: titleRu ? titleEn : "", synopsis });
  adoptTiles($("#avRecs"), tiles);

  const initialTitles = uniq([
    titleEn, a.title, a.title_english, a.title_japanese,
    ...(a.title_synonyms || []),
  ]).filter(Boolean);
  const player = new Player({ malId, titles: initialTitles, anime: a });
  player._shellCleanup = shellCleanup;
  // С чем страница открылась — чтобы правка в панели Anime Social (скрыть, 18+) перестроила её сразу
  player._siteFlags = { hidden: site.isHidden(malId), adult: site.isAdult(malId) };
  state.current = player;
  player.init();
  account.renderTitleFriends(malId, () => !player.destroyed);

  shikiP.then(shiki => {
    if (!shiki || player.destroyed) return;
    applyShiki(malId, a, shiki);
    const newTitles = [shiki.russian, ...(shiki.synonyms || [])].filter(Boolean);
    if (newTitles.length) player.addTitles(newTitles);
  });

  anilistP.then(al => { if (al && !player.destroyed) applyAnilist(al); });
  charsP.then(chars => { if (!player.destroyed) renderCharacters(chars); });
  recsP.then(recs => { if (!player.destroyed) renderRecommendations(recs); });
}

/** Сведения тайтла в форме Jikan, какую ждут каркас страницы и плеер, из данных сервера (#av-preload): названия,
 *  описание, постер, год, тип, статус, число серий, оценка, жанры и адрес в MyAnimeList, а со снимком сервера
 *  (core/modules/title_snapshot.py) — и голоса, темы, длительность, рейтинг, трейлер, студии и связи для полосы
 *  сезонов, как в каркасе сервера; остального нет */
function _animeFromSSR(d) {
  const id = Number(d.mal_id);
  const poster = d.poster_url || "";
  const s = d.snapshot || {};
  const named = list => (list || []).map(name => ({ name }));
  return {
    mal_id: id, url: s.url || `https://myanimelist.net/anime/${id}`,
    title: d.title_en || "", title_english: d.title_en || "", title_japanese: d.title_jp || "",
    synopsis: d.synopsis || "", images: { jpg: { large_image_url: poster, image_url: poster } },
    year: d.year || null, type: d.kind || "", status: d.airing_status || "",
    episodes: d.episodes_total || null, score: s.score || d.score || null, scored_by: s.scored_by || null,
    genres: named(d.genres), themes: named(s.themes), studios: named(s.studios),
    duration: s.duration || "", rating: s.rating || "", trailer: { youtube_id: s.trailer || "" },
    relations: (s.relations || []).map(r =>
      ({ relation: r.relation, entry: [{ mal_id: r.mal_id, type: "anime", name: r.name }] })),
  };
}

/** Данные тайтла, вписанные сервером в страницу (#av-preload): разобранный элемент убирается со страницы; данные о
 *  тайтле expectedMalId — возврат, иначе null. Элемента нет — null; не разбирается — null, и он остаётся */
function _consumeSSRPreload(expectedMalId) {
  const el = document.querySelector("#av-preload");
  if (!el) return null;
  try {
    const data = JSON.parse(el.textContent || "null");
    el.remove();
    if (data && Number(data.mal_id) === Number(expectedMalId)) return data;
  } catch { /* ignore */ }
  return null;
}
