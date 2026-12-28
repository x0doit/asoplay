/*
 * «Пропустить» на отрезках Kodik без названия (решение (Б) 25.12). Своя разметка озвучки у Kodik в нашем кадре
 * приходит с frame-ready (js/player/kodik-marks.js ownStreamMarks): skips — отрезки, которые Kodik не считает ни
 * опенингом, ни эндингом (правило 180 с, core/modules/player/kodik_marks.py), а показывает на них «Пропустить». У нас —
 * такая же кнопка AsoPlayer.skips (отрезок вида skip, js/player/skip.js) на месте «Пропустить опенинг»: видна весь
 * отрезок, нажатие — к его концу. Отрезок главнее нашего опенинга (в списке виджета он первым), «Неточно?» над ним
 * нет: отрезок не наш. Во весь экран при видимой «Следующей серии» кнопки отрезка нет: кнопка одна за раз (правило
 * виджета). В кадре Kodik свой «Пропустить» показывает сам Kodik — там кнопки нет.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

/** Отрезки «Пропустить» своей разметки текущего кадра при длине серии d — для AsoPlayer.skips ({ from, to, kind:
 *  "skip" }): только наш кадр (вид перемотки frame), разметка этого кадра, d больше 30 с, конец не дальше d; иначе —
 *  пусто */
export function kodikSkipParts(player, d) {
  const marks = player._ownMarks;
  if (player._seekKind !== "frame" || !marks?.skips?.length || marks.doc !== player._frameSrc() || !(d > 30)) {
    return [];
  }
  return marks.skips.filter(([, end]) => end <= d).map(([from, to]) => ({ from, to, kind: "skip" }));
}
