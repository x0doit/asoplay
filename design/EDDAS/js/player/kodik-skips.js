/*
 * «Пропустить» на отрезках Kodik без названия (решение (Б) 25.12). Своя разметка озвучки у Kodik в нашем кадре
 * приходит с frame-ready (js/player/kodik-marks.js ownStreamMarks): skips — отрезки, которые Kodik не считает ни
 * опенингом, ни эндингом (правило 180 с, core/modules/player/kodik_marks.py), а показывает на них «Пропустить». У нас —
 * такая же кнопка на месте «Пропустить опенинг»: видна весь отрезок, нажатие — к его концу. Отрезок главнее нашей
 * «Пропустить опенинг» (js/player/skip.js прячет её), «Неточно?» над ним нет: отрезок не наш. Во весь экран при видимой
 * «Следующей серии» кнопка прячется (css/title/08-player-skip.css): кнопка одна за раз. В кадре Kodik свой
 * «Пропустить» показывает сам Kodik — там кнопки нет.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $ } from "../app/base.js";

/** Кнопка «Пропустить» в слое кнопок — создаётся один раз, в конце слоя (после «Следующей серии»: на этом держится
 *  правило CSS для полного экрана); нет слоя — null */
function kodikSkipButton() {
  const layer = $("#avSkips");
  let el = $("#avSkipSeg");
  if (layer && !el) {
    el = Object.assign(document.createElement("button"), { type: "button", id: "avSkipSeg", hidden: true,
      className: "sp-skip sp-skip--op sp-skip--seg" });
    el.innerHTML = '<i class="fas fa-forward" aria-hidden="true"></i><span>Пропустить</span>';
    layer.appendChild(el);
  }
  return layer ? el : null;
}

/** Отрезок «Пропустить» своей разметки текущего кадра под позицией t при длине серии d — [начало, конец]: только наш
 *  кадр (вид перемотки frame), разметка этого кадра, d больше 30 с, конец не дальше d, t в [начало, конец); иначе
 *  null */
export function kodikSkipAt(player, t, d) {
  const marks = player._ownMarks;
  if (player._seekKind !== "frame" || !marks?.skips?.length || marks.doc !== player._frameSrc() || !(d > 30)) {
    return null;
  }
  return marks.skips.find(([start, end]) => end <= d && t >= start && t < end) || null;
}

/** Кнопка по отрезку span (kodikSkipAt или null). Нажатие ставится один раз на плеер: сначала сверка again —
 *  позиция могла уйти; затем перемотка к концу отрезка под позицией */
export function syncKodikSkip(player, span, again) {
  const el = kodikSkipButton();
  if (!el) return;
  if (el._player !== player) {
    el._player = player;
    el.onclick = () => {
      again();
      const now = kodikSkipAt(player, Number(player._lastTime) || 0, Number(player._duration) || 0);
      if (el.hidden || !now) return;
      el.hidden = true;
      player._seekPlayer(now[1]);
    };
  }
  el.hidden = !span;
}
