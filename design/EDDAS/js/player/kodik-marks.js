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
 * (ownStreamMarks). Своя — первой в цепочке краёв (js/player/skip-chain.js), чужая — после поправок зрителей. Новый
 * кадр всё сбрасывает (js/player/frame.js), кнопки ставит js/player/skip.js.
 *
 * Автор: Чепела Даниэль Максимович.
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
 *  core/modules/player/kodik_own.py) — на player._ownMarks: та же своя разметка, что у кадра Kodik, и отрезки без
 *  вида — «Пропустить» Kodik (skips, js/player/kodik-skips.js). Опенинг в ней есть — чужую не спрашивают; нет —
 *  спросят, как у CVH и VK. Нет ни опенинга, ни эндинга, ни отрезков — ничего */
export function ownStreamMarks(player, marks) {
  const doc = player._frameSrc(), opening = markSpan(marks?.opening), ending = markSpan(marks?.ending);
  const skips = Array.isArray(marks?.skips) ? marks.skips.map(markSpan).filter(Boolean) : [];
  if (!doc || !(opening || ending || skips.length)) return;
  player._ownMarks = { doc, opening, ending, skips };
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

/** Отрезок which (opening или ending) разметки marks текущего кадра при длине серии d: конец не дальше d, у эндинга
 *  начало во второй половине серии; разметка была для другого кадра или отрезка нет — null */
function spanOf(player, marks, which, d) {
  const span = marks && marks.doc === player._frameSrc() ? marks[which] : null;
  if (!span || !(d > 60) || span[1] > d) return null;
  return which === "ending" && span[0] < d / 2 ? null : span;
}

/** Чужой отрезок which текущего кадра при длине серии d (spanOf) */
export function foreignSpan(player, which, d) {
  return spanOf(player, player._foreignMarks, which, d);
}

/** Свой отрезок which озвучки текущего кадра при длине серии d: у кадра Kodik — из его документа (эндинг — по
 *  kodikEnding), у Kodik в нашем кадре — с frame-ready (spanOf); нет — null */
export function ownSpan(player, which, d) {
  if (!player._frameIsKodik) return spanOf(player, player._ownMarks, which, d);
  if (which === "ending") return kodikEnding(player, d);
  const marks = player._kodikMarks;
  return marks && marks.doc === player._frameSrc() ? marks.opening : null;
}

/** Спросить чужую разметку — один раз на кадр: кадр наш или Kodik, длина серии больше 60 с, у Kodik своя разметка уже
 *  пришла и опенинга в ней нет, серия у источника из YUMMY. Годный ответ (отрезки как markSpan, конец не дальше d) —
 *  на player._foreignMarks {doc, opening, ending}, затем done(). «unknown», «none» и сбой — в этом кадре больше не
 *  спрашиваем */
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
    player._foreignMarks = { doc, opening: fit(found.opening), ending: fit(found.ending) };
    done();
  }).catch(() => {});
}
