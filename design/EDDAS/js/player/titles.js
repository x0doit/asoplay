/*
 * Серии и названия плеера: серия, которую смотрела вкладка, новые названия для поиска и поиск заново, список серий
 * источника, клип ли тайтл, премьера (дата и время эфира) и запросы для поиска.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $, uniq } from "../app/base.js";
import { ruEpisodeTitle, isGenericEpisodeTitle } from "../app/text.js";
import { NON_ANIME_TYPES } from "../app/cards.js";

const WEEKDAYS = ["sundays", "mondays", "tuesdays", "wednesdays", "thursdays", "fridays", "saturdays"];

/** Слот эфира из broadcast Jikan — строки «Sundays at 01:30 (JST)» или объекта с ней (string): { weekday, hour,
 *  minute } по Токио, weekday — как у getUTCDay (0 — воскресенье). Часа нет («Mondays at Unknown», «Unknown»), пояс не
 *  JST или строка не разбирается — null */
function airingSlot(broadcast) {
  const text = String((broadcast && typeof broadcast === "object" ? broadcast.string : broadcast) || "").trim();
  const m = /^([A-Za-z]+) at (\d{1,2}):(\d{2}) \(JST\)$/.exec(text);
  if (!m) return null;
  const weekday = WEEKDAYS.indexOf(m[1].toLowerCase());
  const hour = Number(m[2]), minute = Number(m[3]);
  if (weekday < 0 || hour > 23 || minute > 59) return null;
  return { weekday, hour, minute };
}

export const titleMethods = {
  /** Ключ sessionStorage, где вкладка помнит серию этого тайтла: av:tab-episode:{malId} */
  _tabEpisodeKey() {
    return `av:tab-episode:${this.malId}`;
  },

  /** Номер серии, которую эта вкладка смотрела на тайтле, из sessionStorage. Записи нет — 0; номер пустой или
   *  запись старше 12 часов — запись удаляется и 0; сбой хранилища или разбора — 0 */
  _readTabEpisodeNum() {
    try {
      const raw = sessionStorage.getItem(this._tabEpisodeKey());
      if (!raw) return 0;
      const data = JSON.parse(raw);
      const ep = Number(data?.ep || 0);
      const at = Number(data?.at || 0);
      if (!ep || (at && Date.now() - at > 12 * 60 * 60 * 1000)) {
        sessionStorage.removeItem(this._tabEpisodeKey());
        return 0;
      }
      return ep;
    } catch (_) {
      return 0;
    }
  },

  /** Запомнить во вкладке серию epNum тайтла (sessionStorage, с отметкой времени); пустой номер — ничего, сбой
   *  хранилища — молча */
  _rememberTabEpisode(epNum) {
    try {
      const ep = Number(epNum || 0);
      if (!ep) return;
      sessionStorage.setItem(this._tabEpisodeKey(), JSON.stringify({ ep, at: Date.now() }));
    } catch (_) {}
  },

  /** Добавить названия для поиска источников, без повторов и пустых. Плеер за окном (_gated) или новых названий
   *  нет — ничего. Источники уже есть: если у серий активного источника есть безымянные — заново его ключи
   *  (_refreshActiveSourceKeys, сбой молча); источников нет — поиск заново (rediscover) */
  async addTitles(newTitles) {
    if (this._gated) return;
    const before = this.titles.length;
    this.titles = uniq([...this.titles, ...newTitles]).filter(Boolean);
    if (this.titles.length === before) return;
    if (Object.keys(this.sources).length) {
      if (this._activeSource && this._episodeTitlesNeedRefresh()) {
        const reqId = this._reqId;
        this._refreshActiveSourceKeys(reqId).catch(() => null);
      }
      return;
    }
    this.rediscover();
  },

  /** Есть ли среди серий безымянные (isGenericEpisodeTitle) — тогда новые названия могут дать им имена */
  _episodeTitlesNeedRefresh() {
    return (this.episodes || []).some(e => isGenericEpisodeTitle(e.name));
  },

  /** Название текущей серии — в строку серии над плеером (#avEpInfo .sp-ep-title), если она есть */
  _syncCurrentEpisodeTitle() {
    const ep = this.episodes?.[this.currentEp];
    const el = $("#avEpInfo .sp-ep-title");
    if (ep && el) el.textContent = ep.name;
  },

  /** Поиск источников заново (discoverWithFallback) — его зовёт addTitles, пока источников нет; прежний поиск, в
   *  том числе из init, этим вытесняется (_discoverySeq). Кэш озвучек сбрасывается, найденный источник рисуется.
   *  Плеер за окном (_gated) или прежний rediscover ещё идёт (_red ставит только он) — ничего; ушли со страницы —
   *  без рисования */
  async rediscover() {
    if (this._gated || this._red) return; this._red = true;
    try {
      await this.discoverWithFallback();
      if (this.destroyed) return;
      this._dubsCache.clear();
      this._renderFoundSource();
    } finally { this._red = false; }
  },

  /** Серии источника в виде плеера: номер, русское название (ruEpisodeTitle), превью, ключ (key и yummyKey) и
   *  источник _src; без номера и с повтором номера — вон; по возрастанию номера */
  _buildEpisodeList(rawEpisodes = []) {
    const seenNums = new Set();
    return rawEpisodes
      .map(e => {
        const num = Number(e.num) || 0;
        return {
          num,
          name: ruEpisodeTitle(e.name || e.title, num),
          preview: e.preview,
          key: e.key,
          yummyKey: e.key,
          _src: e._src,
        };
      })
      .filter(e => {
        if (!e.num || seenNums.has(e.num)) return false;
        seenNums.add(e.num);
        return true;
      })
      .sort((a, b) => a.num - b.num);
  },

  /** Клип или промо-ролик ли тайтл — только по типу (NON_ANIME_TYPES): у настоящих ONA и TV-короткометражек серия
   *  бывает в минуту; у сеток каталога свой фильтр по длительности (_isRealAnime) */
  _isNonAnime() {
    // Type only: real ONA/TV shorts can run a minute per episode. Catalog grids
    // keep their own duration filter (_isRealAnime).
    return NON_ANIME_TYPES.has(this.anime?.type);
  },

  /** Премьера по сведениям Jikan. Тайтл вышел (в статусе нет «not yet») — null. Иначе по дате начала показа:
   *  - точной даты нет — { kind: "none" }: даты нет, она не разбирается или известны только месяц и год (у
   *    aired.prop.from нет дня — тогда aired.from стоит на первом числе);
   *  - дата впереди — { kind: "ahead", at, timed }; прошла, а статус ещё старый, — { kind: "passed", at, timed }.
   *    timed — at со временем эфира по Токио: broadcast «Sundays at 01:30 (JST)» и тот же день недели, что у даты
   *    (ночные слоты MAL ставит на календарный день); иначе at — начало этого дня по Токио */
  _premiere() {
    const a = this.anime;
    if (!String(a?.status || "").toLowerCase().includes("not yet")) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(a?.aired?.from || ""));
    const prop = a?.aired?.prop?.from;
    if (!m || (prop && !prop.day)) return { kind: "none" };
    const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
    const slot = airingSlot(a.broadcast);
    const timed = !!slot && slot.weekday === new Date(Date.UTC(y, mo, d)).getUTCDay();
    // Токио — UTC+9, без летнего времени
    const at = new Date(Date.UTC(y, mo, d, (timed ? slot.hour : 0) - 9, timed ? slot.minute : 0));
    if (isNaN(at.getTime())) return { kind: "none" };
    return { kind: at > new Date() ? "ahead" : "passed", at, timed };
  },

  /** Запросы для поиска источников из названий titles: само название; в нём три значимых слова и больше (длиннее 4
   *  букв, не стоп-слова) — первые два, последние два (от четырёх слов) и каждое длиннее 6 букв; одно-два — самое
   *  длинное, если оно длиннее 5 букв. Без повторов, не больше 10 */
  _expandQueries(titles) {
    const STOP = new Set(["the","and","for","with","to","of","in","on","из","от","был","была","было","так","что","как","это","для","и","в","на","с","а","я","ей","им","их","же","ли","по","не","но","или","к","о","об","из","от"]);
    const out = new Set();
    for (const t of titles) {
      if (!t) continue;
      out.add(t);
      const words = t.replace(/[^\p{L}\s]/gu, " ").split(/\s+/).filter(w => w.length > 4 && !STOP.has(w.toLowerCase()));
      if (words.length >= 3) {
        out.add(words.slice(0, 2).join(" "));
        if (words.length >= 4) out.add(words.slice(-2).join(" "));
        for (const w of words) if (w.length > 6) out.add(w);
      } else if (words.length >= 1) {
        const longest = words.slice().sort((a, b) => b.length - a.length)[0];
        if (longest && longest.length > 5) out.add(longest);
      }
    }
    return [...out].slice(0, 10);
  },
};
