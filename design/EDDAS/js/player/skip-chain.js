/*
 * Края кнопок поверх видео по цепочке (жалоба #25, шаг 3 поиска опенинга): у каждого края — первое, что есть: своя
 * разметка Kodik этой озвучки (i), своя поправка зрителя (mine), поправка, на которой сошлись двое зрителей (people),
 * разметка другой озвучки Kodik той же серии (ii), свой поиск по звуку (audio). У кадра Kodik со своей разметкой
 * опенинга его показывает кнопка Kodik — нашей «Пропустить опенинг» нет. Отметки Kodik и зрителей точные: кнопка
 * опенинга видна с начала + 1 с до конца − 1 с; края своего поиска сервер отдаёт уже с запасом. Опенинг — только если
 * начало раньше конца, а конец не дальше серии; начало эндинга — во второй половине серии, нет его — «Следующая серия»
 * за NEXT_TAIL_S до конца. Поправить («Неточно?») можно края не из своей разметки Kodik и только когда сервер
 * поправки принимает (fixes ответа /src/skip). Без DOM и запросов: кнопки — js/player/skip.js, окно поправки —
 * js/player/skip-fix.js.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

export const NEXT_TAIL_S = 150;  // «Следующая серия» без эндинга — последние 2,5 минуты
const MARGIN = 1;                // у точных отметок: начало опенинга + 1 с, конец − 1 с

/** Первое конечное число из списка [значение, откуда]: {value, from}; нет — null */
function first(list) {
  for (const [value, from] of list) if (Number.isFinite(value)) return { value, from };
  return null;
}

/** Края серии длиной d. own и foreign — отрезки {opening, ending} своей разметки Kodik (i) и другой озвучки (ii),
 *  answer — ответ /src/skip этого кадра или null, kodikFrame — кадр Kodik, а не наш. Ответ: op — {at, to} кнопки
 *  опенинга или null; ed — {at}: с какой секунды «Следующая серия»; raw — края, как их показывает окно поправки
 *  (null — края нет); fix — {op, ed}: можно ли их поправить */
export function chainEdges({ d, kodikFrame, own, foreign, answer }) {
  const mine = answer?.mine || {}, pair = answer?.op || [], from = answer?.from || {};
  const shared = origin => origin === "people" || origin === "admin";
  const opEdge = (i, name) => first([
    [own.opening?.[i], "kodik"], [mine[name], "mine"], [shared(from.op) ? pair[i] : null, "people"],
    [foreign.opening?.[i], "foreign"], [from.op === "audio" ? pair[i] : null, "audio"],
  ]);
  const start = opEdge(0, "op_start"), end = opEdge(1, "op_end");
  const ending = first([
    [own.ending?.[0], "kodik"], [mine.ed_start, "mine"], [shared(from.ed) ? answer.ed : null, "people"],
    [foreign.ending?.[0], "foreign"], [from.ed === "audio" ? answer.ed : null, "audio"],
  ]);
  const at = start && (start.from === "audio" ? start.value : start.value + MARGIN);
  const to = end && (end.from === "audio" ? end.value : end.value - MARGIN);
  const op = start && end && !(kodikFrame && own.opening) && at >= 0 && at < to && to <= d ? { at, to } : null;
  const ed = ending && ending.value >= d / 2 && ending.value < d ? ending.value : null;
  const fixes = answer?.fixes === true;
  return {
    op,
    ed: { at: ed ?? d - NEXT_TAIL_S },
    raw: { op_start: start ? start.value : null, op_end: end ? end.value : null, ed_start: ed },
    fix: { op: fixes && !own.opening, ed: fixes && !own.ending },
  };
}
