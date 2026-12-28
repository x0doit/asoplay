/*
 * Чат серии, чистая логика без DOM и без запросов: минута серии, слова и даты, окна списка, порядок комментариев и
 * пауза после отказа. Полоски поверх видео — обрезка текста, дорожки, расписание и правило владельца — в
 * js/chat/strips-logic.js. Без импортов — её проверяют node-тесты (design/EDDAS/tests/episode-chat.test.cjs).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

// Список — окнами по минуте серии: первое — 5 минут до и после текущей, дальше — по 10 минут; в запросе до 100
export const WINDOW = { around: 300, step: 600, narrow: 60, page: 100, maxPages: 10, end: 86400 };

const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября",
  "ноября", "декабря"];
const two = n => String(n).padStart(2, "0");

/** Минута серии: «04:35», с часами — «1:02:09». */
export function fmtMoment(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${two(m)}:${two(s % 60)}`;
}

/** Форма слова по числу: plural(2, ["ответ", "ответа", "ответов"]) — «ответа». */
export function plural(n, forms) {
  const a = Math.abs(n) % 100, b = a % 10;
  return forms[a > 10 && a < 20 ? 2 : b === 1 ? 0 : b >= 2 && b <= 4 ? 1 : 2];
}

/** Полная дата, как на сайте соцсети: «2 ноября 2026 в 15:44» (время зрителя). */
export function fullDate(unix) {
  const d = new Date(Number(unix) * 1000);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} в ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Имя автора: «Имя Фамилия», без них — адрес страницы. */
export function authorName(author) {
  const name = `${author?.first_name || ""} ${author?.last_name || ""}`.trim();
  return name || author?.alias || "Пользователь";
}

/** Спойлер ли комментарий на минуте moment (у ответа — минута корневого): серия до неё ещё не дошла, размытие
 * включено и человек не открыл его сам. Полоски на видео спойлерами не бывают — они идут, когда серия дошла. */
export function isSpoiler(moment, t, hide = true, revealed = false) {
  return hide && !revealed && moment !== null && moment !== undefined && moment !== "" && Number(moment) > t;
}

/** Корневой ли комментарий: у ответа thread — id корневого. */
export function isRoot(c) {
  return !c.thread || c.thread === c.id;
}

/** Порядок чата: по минуте, затем по id — как sort=moment у соцсети. */
export function byMoment(a, b) {
  return (a.moment - b.moment) || (a.id - b.id);
}

/** Индекс первого элемента с минутой больше t (там стоит отметка «Сейчас»). */
export function firstAfter(roots, t) {
  let lo = 0, hi = roots.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (roots[mid].moment > t) hi = mid; else lo = mid + 1;
  }
  return lo;
}

/** Вставить корневой в отсортированный список без повторов; true — вставлен. */
export function insertSorted(roots, c) {
  if (roots.some(x => x.id === c.id)) return false;
  let i = firstAfter(roots, c.moment);
  while (i > 0 && roots[i - 1].moment === c.moment && roots[i - 1].id > c.id) i -= 1;
  roots.splice(i, 0, c);
  return true;
}

/** Первое окно списка: 5 минут до и после минуты t. */
export function windowAround(t) {
  const at = Math.max(0, Math.floor(Number(t) || 0));
  return [Math.max(0, at - WINDOW.around), Math.min(WINDOW.end, at + WINDOW.around)];
}

/** Окно раньше загруженного: wide — 10 минут, иначе минута (для очень плотного куска). */
export function windowBefore(lo, wide = true) {
  return [Math.max(0, lo - (wide ? WINDOW.step : WINDOW.narrow)), lo - 1];
}

/** Окно позже загруженного: 10 минут. */
export function windowAfter(hi) {
  return [hi + 1, Math.min(WINDOW.end, hi + WINDOW.step)];
}

/** Пауза после отказа (время в мс): 5 с, дальше вдвое до 60 с; Retry-After сервера важнее своей; успех сбрасывает. */
export class Backoff {
  /** first и max — первая и самая долгая пауза. */
  constructor(first = 5000, max = 60000) {
    this.first = first;
    this.max = max;
    this.wait = 0;
    this.until = 0;
  }

  /** Можно ли уже просить снова. */
  ready(now) {
    return now >= this.until;
  }

  /** Отказ: следующая пауза; retryAfter — секунды из Retry-After. Возвращает паузу в мс. */
  fail(now, retryAfter = 0) {
    this.wait = this.wait ? Math.min(this.max, this.wait * 2) : this.first;
    const pause = retryAfter > 0 ? retryAfter * 1000 : this.wait;
    this.until = now + pause;
    return pause;
  }

  /** Успех: пауз нет. */
  ok() {
    this.wait = 0;
    this.until = 0;
  }
}
