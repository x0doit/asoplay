/*
 * Кнопки поверх видео (жалобы №6 и #25). «Пропустить опенинг» — только по точному времени опенинга, без прыжков
 * наугад (решение 25.12); таких времён пока нет ни у одного кадра, поэтому кнопка скрыта везде. «Следующая серия» — во
 * весь экран в последние 2,5 минуты: серия отмечается досмотренной, следующая начинается сама, как после автоперехода
 * (js/player/next-play.js), и полный экран остаётся. Времени эндинга у источников нет — окно по позиции плеера.
 * «Следующая серия» — только кадрам, которые страница перематывает и чьё время знает: нашему (CVH, VK) и Kodik, над
 * его кнопками (свою «Пропустить опенинг» он показывает сам, решение 24.12); другим кадрам — никаких. Разметка — в
 * каркасе страницы (js/app/anime-shell-html.js), место и вид —
 * css/title/08-player-skip.css; сверка — на каждой точке просмотра (js/player/progress.js), перемотке Kodik
 * (js/player/autonext.js: на паузе он шлёт только её), смене серии (js/player/episodes.js) и новом кадре
 * (js/player/frame.js).
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $ } from "../app/base.js";
import { armNextPlay } from "./next-play.js";

const NEXT_TAIL_S = 150;   // «Следующая серия» — последние 2,5 минуты: эндинг обычно начинается минуты за две до конца

/** Сверить кнопки с плеером. «Пропустить опенинг» скрыта: точного времени опенинга нет ни у одного кадра.
 *  «Следующая серия» — нашему кадру и Kodik (кадр — по виду перемотки), когда позиция и длина серии известны (длина
 *  больше 30 с), в последние 2,5 минуты, не на последней серии (видна только во весь экран — правило CSS). У Kodik —
 *  своё место (is-kodik). Разметки нет — ничего; нажатие ставится один раз на плеер */
export function syncSkips(player) {
  const layer = $("#avSkips"), op = $("#avSkipOp"), next = $("#avSkipNext");
  if (!layer || !op || !next) return;
  if (next._player !== player) {
    next._player = player;
    next.onclick = () => skipToNext(player);
  }
  const kind = player._seekKind;
  const t = Number(player._lastTime) || 0, d = Number(player._duration) || 0;
  op.hidden = true;
  next.hidden = !((kind === "frame" || kind === "kodik") && d > 30 && t > 0 && t >= d - NEXT_TAIL_S
    && player.currentEp < player.episodes.length - 1);
  layer.classList.toggle("is-kodik", kind === "kodik");
}

/** «Следующая серия»: сначала сверка — серия могла смениться или окно пройти; затем серия отмечается досмотренной
 *  (последние 2,5 минуты — уже её конец) и следующая начинается сама, как после автоперехода */
function skipToNext(player) {
  syncSkips(player);
  const next = $("#avSkipNext");
  if (!next || next.hidden) return;
  next.hidden = true;
  player._recordCurrentEpisodeComplete({ tail: NEXT_TAIL_S });
  armNextPlay(player, player.playEpisode(player.currentEp + 1));
}
