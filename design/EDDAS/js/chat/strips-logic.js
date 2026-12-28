/*
 * Чат серии, чистая логика полосок поверх видео: обрезка текста полоски, сколько дорожек влезает в кадр и расписание
 * полосок по времени видео. Без DOM и без запросов; из соседей — только firstAfter из js/chat/logic.js. Её проверяют
 * node-тесты (design/EDDAS/tests/episode-chat-strips.test.cjs).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Правило полосок (владелец, 02.11.2026): только корневые комментарии с минутой, пока включён чат и идёт видео.
 * Дорожек до 4 на компьютере и 2 на телефоне; полоска живёт 6 с времени видео (на паузе замирает). На минуту
 * серии — до 12 полосок (телефон — 6), и из комментариев ближе 10 с друг к другу — не больше 4 (телефон — 2): в обоих
 * случаях идут самые отмеченные «Нравится», при равных — написанный раньше. Свободной дорожки полоска ждёт до 3 с,
 * потом остаётся только в списке. После перемотки — с нового места, без залпа пропущенного, как в повторах чата
 * Twitch и YouTube: назад — всё дальше новой позиции снова ждёт своей минуты. Комментарий в самой точке
 * приземления — уже с нового места (landing): кнопка минуты ведёт ровно на него, Kodik шлёт время целыми секундами.
 * Текст — до 80 знаков (телефон — 40) по границе слова, обрезанный кончается жирным «…».
 */
import { firstAfter } from "./logic.js";

export const STRIP = {
  life: 6,
  wait: 3,
  rateWindow: 10,
  seekJump: 2.5,
  landing: 2,
  desktop: { lanes: 4, perMinute: 12, perWindow: 4, chars: 80 },
  phone: { lanes: 2, perMinute: 6, perWindow: 2, chars: 40 },
};

/** Текст полоски: до max знаков по границе слова. [текст, обрезан ли] — к обрезанному страница ставит жирное «…». */
export function cutStrip(text, max) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  if (chars.length <= max) return [flat, false];
  let part = chars.slice(0, max).join("");
  const space = part.lastIndexOf(" ");
  if (space >= Math.floor(part.length * 0.6)) part = part.slice(0, space);
  return [part.replace(/[\s.,;:!?…\-–—]+$/u, ""), true];
}

/** Сколько дорожек полосок влезает: от 64 px под верхом кадра до 64 px над низом, не больше cap. */
export function lanesFor(height, step, cap) {
  return Math.max(1, Math.min(cap, Math.floor((Number(height) - 128) / Math.max(1, step))));
}

/** Расписание полосок по времени видео: tick(t) отдаёт видимые полоски [{id, lane, comment}]. */
export class StripScheduler {
  /** Пустое расписание для компьютера. */
  constructor() {
    this.mode = STRIP.desktop;
    this.lanes = STRIP.desktop.lanes;
    this.roots = [];
    this._picked = new Map();
    this.reset(null);
  }

  /** Телефон или компьютер и сколько дорожек влезло в кадр. */
  configure({ phone = false, lanes = 4 } = {}) {
    this.mode = phone ? STRIP.phone : STRIP.desktop;
    this.lanes = Math.max(1, Math.min(this.mode.lanes, lanes));
    this.active = this.active.filter(s => s.lane < this.lanes);
    this._picked.clear();
  }

  /** Корневые комментарии чата по порядку минут; отбор по «Нравится» считается заново. */
  setRoots(roots) {
    this.roots = roots;
    this._picked.clear();
  }

  /** С нового места: видимых и ждущих нет, пропущенное не догоняется. last — где видео (по нему видны прыжки),
   * passed — докуда комментарии пройдены: точка приземления и STRIP.landing секунд до неё — ещё впереди. */
  reset(t) {
    this.active = [];
    this.queue = [];
    this.started = [];
    this.shown = new Set();
    this.last = t;
    this.passed = t === null ? null : t - STRIP.landing;
  }

  /** Живой комментарий у текущей минуты (свой или только что пришедший) — в очередь сразу. */
  push(c, t) {
    if (this.shown.has(c.id)) return;
    this.shown.add(c.id);
    this.queue.push({ c, deadline: t + STRIP.wait });
  }

  /** Отобранные в минуте m: от самых отмеченных «Нравится» — пока норма минуты не набрана и рядом (ближе 10 с)
   * отобрано меньше нормы на 10 с. */
  _pick(m) {
    let set = this._picked.get(m);
    if (set) return set;
    const lo = m * 60;
    const ranked = this.roots.slice(firstAfter(this.roots, lo - 1), firstAfter(this.roots, lo + 59))
      .sort((a, b) => ((b.likes_count || 0) - (a.likes_count || 0)) || ((a.date || 0) - (b.date || 0)) || (a.id - b.id));
    const chosen = [];
    for (const c of ranked) {
      if (chosen.length >= this.mode.perMinute) break;
      if (chosen.filter(x => Math.abs(x.moment - c.moment) < STRIP.rateWindow).length < this.mode.perWindow) chosen.push(c);
    }
    set = new Set(chosen.map(c => c.id));
    this._picked.set(m, set);
    return set;
  }

  /** Время видео t: снять отжившие, поставить в очередь пройденные, раздать свободные дорожки. */
  tick(t) {
    if (this.last === null || t < this.last - 0.5 || t - this.last > STRIP.seekJump) this.reset(t);
    if (t > this.passed) {
      for (let i = firstAfter(this.roots, Math.floor(this.passed)); i < this.roots.length; i += 1) {
        const c = this.roots[i];
        if (c.moment > t) break;
        if (c.moment <= this.passed || this.shown.has(c.id) || !this._pick(Math.floor(c.moment / 60)).has(c.id)) continue;
        this.shown.add(c.id);
        this.queue.push({ c, deadline: c.moment + STRIP.wait });
      }
      this.passed = t;
    }
    this.last = Math.max(this.last, t);
    this.active = this.active.filter(s => t - s.start < STRIP.life && t >= s.start - 0.5);
    this.queue = this.queue.filter(q => t <= q.deadline);
    this.started = this.started.filter(at => t - at < STRIP.rateWindow);
    this.queue.sort((a, b) => ((b.c.likes_count || 0) - (a.c.likes_count || 0)) || (a.c.moment - b.c.moment) || (a.c.id - b.c.id));
    while (this.queue.length && this.started.length < this.mode.perWindow) {
      const used = new Set(this.active.map(s => s.lane));
      let lane = 0;
      while (lane < this.lanes && used.has(lane)) lane += 1;
      if (lane >= this.lanes) break;
      const { c } = this.queue.shift();
      this.active.push({ id: c.id, lane, start: t, comment: c });
      this.started.push(t);
    }
    return this.active;
  }
}
