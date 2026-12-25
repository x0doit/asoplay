/*
 * Разметка Kodik (жалоба #25): опенинг и эндинг из документа его кадра, а кадру без своего опенинга — другой озвучки
 * Kodik той же серии.
 * Своя: мост шлёт её странице один раз (player/bridge/06-marks.js, asoplay:skips), разбирает сервер
 * (core/modules/player/kodik_marks.py). Сообщение берётся только для текущего кадра Kodik: адрес документа (doc) должен
 * совпасть с адресом кадра, иначе поздний ответ прежней серии в том же iframe лёг бы на новую. Такое же сообщение может
 * прислать любой скрипт в кадре Kodik, поэтому числа строго: 0 ≤ начало < конец, конец не дальше длины серии; иначе —
 * как без разметки. Тот же мост сообщает, видна ли кнопка «Пропустить» Kodik (asoplay:kodik-skip).
 * Чужая (#25 (ii)): нашему кадру (CVH, VK) и Kodik без своего опенинга — один запрос на кадр (/player/kodik-marks,
 * core/modules/player/kodik_foreign.py), когда длина серии известна, а у Kodik своя разметка уже пришла; только у серий
 * oldyummy и yummy_anime (YUMMY). Ответ — так же строго. Kodik в нашем кадре шлёт свою разметку с frame-ready
 * (ownStreamMarks). Новый кадр всё сбрасывает (js/player/frame.js), кнопки ставит js/player/skip.js.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { api } from "../app/api.js";

const YUMMY = ["oldyummy", "yummy_anime"];  // источники, у чьей серии сервер знает все озвучки с адресами плееров

/** Отрезок [начало, конец] из сообщения: два конечных числа, 0 ≤ начало < конец; иначе null */
function markSpan(value) {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [start, end] = value;
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start < end ? [start, end] : null;
}

/** Сообщение asoplay:skips. Для текущего кадра Kodik — разметка с адресом кадра на player._kodikMarks. true —
 *  сообщение разметки (взято или нет), иначе false */
export function takeKodikMarks(player, data) {
  if (data?.type !== "asoplay:skips") return false;
  const doc = player._frameSrc();
  if (!player._frameIsKodik || !doc || data.doc !== doc) return true;
  player._kodikMarks = { doc, own: data.own === true, opening: markSpan(data.opening), ending: markSpan(data.ending) };
  return true;
}

/** Сообщение asoplay:kodik-skip: видна ли кнопка «Пропустить» Kodik — для текущего кадра Kodik на
 *  player._kodikSkipShown. true — сообщение сторожа (взято или нет), иначе false */
export function takeKodikSkip(player, data) {
  if (data?.type !== "asoplay:kodik-skip") return false;
  const doc = player._frameSrc();
  if (player._frameIsKodik && doc && data.doc === doc) player._kodikSkipShown = data.shown === true;
  return true;
}

/** Своя разметка озвучки у Kodik в нашем кадре (asoplay:frame-ready, marks — kodik_marks.find сервера,
 *  core/modules/player/kodik_own.py): как чужая у нашего кадра, только точная. Опенинг в ней есть — чужую не
 *  спрашивают; нет — спросят, как у CVH и VK, а свой эндинг останется (askForeignMarks). Нет ни опенинга, ни
 *  эндинга — ничего */
export function ownStreamMarks(player, marks) {
  const doc = player._frameSrc(), opening = markSpan(marks?.opening), ending = markSpan(marks?.ending);
  if (!doc || !(opening || ending)) return;
  player._foreignMarks = { doc, opening, ending };
  if (opening) player._foreignAsked = doc;
}

/** Эндинг своей разметки текущего кадра Kodik при длине серии d: [начало, конец] — если конец не дальше длины, а
 *  начало во второй половине серии (явный [ending] посреди серии держал бы кнопку минутами); иначе null */
export function kodikEnding(player, d) {
  const marks = player._kodikMarks;
  if (!marks || marks.doc !== player._frameSrc() || !marks.ending || !(d > 30)) return null;
  const [start, end] = marks.ending;
  return end <= d && start >= d / 2 ? marks.ending : null;
}

/** Чужой отрезок which (opening или ending) текущего кадра при длине серии d: конец не дальше d, у эндинга начало во
 *  второй половине серии; ответ был для другого кадра или отрезка нет — null */
export function foreignSpan(player, which, d) {
  const marks = player._foreignMarks;
  const span = marks && marks.doc === player._frameSrc() ? marks[which] : null;
  if (!span || !(d > 60) || span[1] > d) return null;
  return which === "ending" && span[0] < d / 2 ? null : span;
}

/** Спросить чужую разметку — один раз на кадр: кадр наш или Kodik, длина серии больше 60 с, у Kodik своя разметка уже
 *  пришла и опенинга в ней нет, серия у источника из YUMMY. Годный ответ (отрезки как markSpan, конец не дальше d) —
 *  на player._foreignMarks {doc, opening, ending}, затем done(); эндинг — свой у Kodik в нашем кадре (ownStreamMarks),
 *  если он годен, иначе чужой. «unknown», «none» и сбой — в этом кадре больше не спрашиваем */
export function askForeignMarks(player, done) {
  const doc = player._frameSrc(), kind = player._seekKind, d = Number(player._duration) || 0;
  if (!doc || player._foreignAsked === doc || !(kind === "frame" || kind === "kodik") || !(d > 60)) return;
  const own = player._kodikMarks;
  if (kind === "kodik" && (own?.doc !== doc || own.opening)) return;
  const ep = player.episodes?.[player.currentEp];
  const key = ep?.yummyKey || ep?.key;
  if (!key || !YUMMY.includes(ep?._src || player._activeSource)) return;
  player._foreignAsked = doc;
  const fit = value => {
    const span = markSpan(value);
    return span && span[1] <= d ? span : null;
  };
  api.kodikMarks(key, doc, d).then(found => {
    if (found?.state !== "ok" || player._frameSrc() !== doc) return;
    const ending = foreignSpan(player, "ending", d) || fit(found.ending);  // свой (ownStreamMarks) — первым
    player._foreignMarks = { doc, opening: fit(found.opening), ending };
    done();
  }).catch(() => {});
}
