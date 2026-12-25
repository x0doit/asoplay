/*
 * Своя разметка Kodik (жалоба #25): опенинг и эндинг из документа его кадра. Мост шлёт их странице один раз
 * (player/bridge/06-marks.js, asoplay:skips), разбирает сервер (core/modules/player/kodik_marks.py). Сообщение берётся
 * только для текущего кадра Kodik: адрес документа (doc) должен совпасть с адресом кадра, иначе поздний ответ прежней
 * серии в том же iframe лёг бы на новую. Такое же сообщение может прислать любой скрипт в кадре Kodik, поэтому числа
 * строго: 0 ≤ начало < конец, конец не дальше длины серии; иначе — как без разметки. Новый кадр разметку сбрасывает
 * (js/player/frame.js), «Следующую серию» по ней ставит js/player/skip.js.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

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

/** Эндинг своей разметки текущего кадра Kodik при длине серии d: [начало, конец] — если конец не дальше длины, а
 *  начало во второй половине серии (явный [ending] посреди серии держал бы кнопку минутами); иначе null */
export function kodikEnding(player, d) {
  const marks = player._kodikMarks;
  if (!marks || marks.doc !== player._frameSrc() || !marks.ending || !(d > 30)) return null;
  const [start, end] = marks.ending;
  return end <= d && start >= d / 2 ? marks.ending : null;
}
