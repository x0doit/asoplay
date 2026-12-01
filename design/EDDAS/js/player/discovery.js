/*
 * Поиск тайтла у источников: оценка кандидатов по названиям, MAL id и году, серии лучшего; поиск волнами по порядку
 * источников.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ruEpisodeTitle, titleSimilarity } from "../app/text.js";
import { state } from "../app/state.js";
import { api } from "../app/api.js";

/** Поиски и серии у источников, что ещё ждут ответа: ключ → общий ответ. Ключ уходит с ответом, удачным или нет:
 *  сервер отдаёт сбой поиска пустым списком, и сохранённый ответ закрепил бы сбой как «ничего нет» для «Повторить»,
 *  повтора H2.1 и rediscover */
const searchesInFlight = new Map(), episodesInFlight = new Map();

/** Ответ на запрос start(), один на ключ id в карте map, пока он ждёт ответа: тот же запрос в это время берёт его
 *  ответ, а не шлёт второй. После ответа — снова на сервер */
function sharedInFlight(map, id, start) {
  let pending = map.get(id);
  if (!pending) {
    pending = start().finally(() => map.delete(id));
    map.set(id, pending);
  }
  return pending;
}

/** Поиск у источника (api.backendSearch), общий на (источник, запрос, год, MAL id): волна rediscover вслед за волной
 *  init берёт ответ поиска, что ещё в пути */
const searchShared = (q, src, yr, mal) => sharedInFlight(searchesInFlight,
  JSON.stringify([src, q, yr || null, mal || null]), () => api.backendSearch(q, src, yr, mal));

/** Серии найденного (api.backendEpisodes), общие на (источник, ключ): обе волны находят тайтл одним общим поиском, а
 *  значит, и одним ключом */
const episodesShared = (key, src) => sharedInFlight(episodesInFlight, JSON.stringify([src, key]),
  () => api.backendEpisodes(key, src));

export const discoveryMethods = {
  /** Поиск тайтла у источника src: серии уже есть и не refresh (по умолчанию нет) — true. Запросы (_expandQueries)
   *  — по два разом; тот же запрос, что ещё ждёт ответа, второй раз не шлётся (searchShared); сбой запроса — пусто.
   *  Кандидат оценивается: похожесть названий, тот же MAL id — 1, чужой — минус 0,25, год (совпал +0,15, рядом
   *  +0,05, дальше трёх лет −0,2); оценка не ниже 1 — дальше не ищется; кандидаты без повторов (адрес, ключ или
   *  название). Лучший ниже 0,3 — false. Его серии (api.backendEpisodes, общие с тем же ключом в пути —
   *  episodesShared): сбой — false; серий нет — false, а при оценке не ниже 1 — пометка «нашёлся без серий»
   *  (_matchedNoEps). Иначе серии с русскими названиями — в sources; true */
  async discoverBackend(src, { refresh = false } = {}) {
    this._askedSources?.add(src);  // источник спрошен — status-watch по нему второй раз не ищет
    if (!refresh && this.sources[`backend:${src}`]?.episodes?.length) return true;
    const yr = this.anime?.year;
    const mal = this.malId;
    const queries = this._expandQueries(this.titles);
    let best = null, bestScore = 0;

    const scoreCandidate = c => {
      const names = [c.title, c.title_en].filter(Boolean);
      let s = 0;
      for (const e of this.titles) for (const n of names) s = Math.max(s, titleSimilarity(n, e));
      const candidateMal = Number(c.mal_id);
      const hasCandidateMal = mal && c.mal_id != null && Number.isFinite(candidateMal);
      if (hasCandidateMal) {
        if (candidateMal === Number(mal)) s = Math.max(s, 1.0);
        else s -= 0.25;
      }
      if (yr && c.year) {
        const diff = Math.abs(c.year - yr);
        if (diff === 0) s += 0.15;
        else if (diff <= 1) s += 0.05;
        else if (diff > 3) s -= 0.2;
      }
      return s;
    };

    const seen = new Set();
    const consider = rows => {
      for (const c of rows || []) {
        const key = c.url || c.key || c.title;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const s = scoreCandidate(c);
        if (s > bestScore) { bestScore = s; best = c; }
      }
    };

    for (let i = 0; i < queries.length; i += 2) {
      const results = await Promise.all(
        queries.slice(i, i + 2).map(t => searchShared(t, src, yr, mal).catch(() => []))
      );
      for (const r of results) consider(r);
      if (bestScore >= 1.0) break;
    }
    if (!best || bestScore < 0.3) return false;
    let eps = [];
    try { eps = await episodesShared(best.key, src); } catch { return false; }
    if (!eps?.length) {
      if (bestScore >= 1.0) this._matchedNoEps = true;
      return false;
    }
    this.sources[`backend:${src}`] = {
      label: src,
      episodes: eps.map((e, i) => ({
        num: e.num ?? i + 1,
        name: ruEpisodeTitle(e.title, e.num ?? i + 1),
        key: e.key, _src: src, preview: e.preview,
      })),
      meta: { title: best.title || this.titles[0], year: best.year },
      _isBackend: true,
    };
    return true;
  },

  /** Поиск источников волнами — по порядку _backendSourcePriority среди тех, что отдаёт сервер: свой плеер любимой
   *  озвучки — один и первым (иначе более быстрая коллекция выиграла бы первую волну), затем по 2, по 3 и
   *  остальные. Каждая волна ждёт до 6 с; как только у источника есть серии, он становится активным и рисуется
   *  (активный с сериями — остаётся). Новый поиск отменяет прежний, уход со страницы — тоже; источников нет —
   *  ничего */
  async discoverWithFallback() {
    const priority = this._backendSourcePriority();
    const available = new Set(state.backendSources || []);
    const pool = priority.filter(s => available.has(s));
    if (!pool.length) return;
    // The favourite's own player goes alone, before the others: a faster collection would win the first wave
    const lead = pool[0] === this._favoriteSource() ? 1 : 0;

    const seq = (this._discoverySeq || 0) + 1;
    this._discoverySeq = seq;
    const adoptFoundSource = () => {
      if (this.destroyed || this._discoverySeq !== seq) return true;
      if (this._activeSource && this.sources[`backend:${this._activeSource}`]?.episodes?.length) return true;
      for (const s of pool) {
        if (this.sources[`backend:${s}`]?.episodes?.length) {
          this._activeSource = s;
          this._renderFoundSource();
          return true;
        }
      }
      return false;
    };

    const runWave = async (wave, waitMs) => {
      let pending = wave.length;
      if (!pending) return false;
      wave.forEach(src => {
        this.discoverBackend(src)
          .catch(() => null)
          .finally(() => {
            pending -= 1;
            adoptFoundSource();
          });
      });
      const deadline = Date.now() + waitMs;
      while (pending > 0 && Date.now() < deadline) {
        if (adoptFoundSource()) return true;
        await new Promise(r => setTimeout(r, 200));
      }
      return adoptFoundSource();
    };

    const waves = [pool.slice(0, lead), pool.slice(lead, lead + 2), pool.slice(lead + 2, lead + 5), pool.slice(lead + 5)];
    for (const wave of waves) {
      if (adoptFoundSource()) return;
      if (await runWave(wave, 6_000)) return;
      if (this.destroyed || this._discoverySeq !== seq) return;
    }
    adoptFoundSource();
  },
};
