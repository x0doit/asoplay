/*
 * Кнопки поверх видео (жалобы №6 и #25). «Пропустить опенинг» — только по точному времени опенинга, без прыжков
 * наугад (решение 25.12); у нашего кадра таких времён нет, а у Kodik со своей разметкой опенинг показывает его кнопка,
 * поэтому наша скрыта везде. «Следующая серия» — во весь экран: серия отмечается досмотренной, следующая начинается
 * сама, как после автоперехода (js/player/next-play.js), и полный экран остаётся. У Kodik со своей разметкой эндинга
 * (js/player/kodik-marks.js) — с начала эндинга до конца серии; иначе — последние 2,5 минуты по позиции плеера.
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
import { kodikEnding } from "./kodik-marks.js";

const NEXT_TAIL_S = 150;   // «Следующая серия» — последние 2,5 минуты: эндинг обычно начинается минуты за две до конца

/** С какой секунды серии длиной d видна «Следующая серия» у кадра вида kind: у Kodik со своим эндингом — с его
 *  начала, иначе за 2,5 минуты до конца */
function nextFrom(player, kind, d) {
  const ending = kind === "kodik" ? kodikEnding(player, d) : null;
  return ending ? ending[0] : d - NEXT_TAIL_S;
}

/** Сверить кнопки с плеером. «Пропустить опенинг» скрыта: нашей кнопке точного времени опенинга нет ни у одного
 *  кадра. «Следующая серия» — нашему кадру и Kodik (кадр — по виду перемотки), когда позиция и длина серии известны
 *  (длина больше 30 с), с nextFrom до конца, не на последней серии (видна только во весь экран — правило CSS). У Kodik
 *  — своё место (is-kodik). Разметки нет — ничего; нажатие ставится один раз на плеер */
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
  next.hidden = !((kind === "frame" || kind === "kodik") && d > 30 && t > 0 && t >= nextFrom(player, kind, d)
    && player.currentEp < player.episodes.length - 1);
  layer.classList.toggle("is-kodik", kind === "kodik");
}

/** «Следующая серия»: сначала сверка — серия могла смениться или окно пройти; затем серия отмечается досмотренной
 *  (окно кнопки — уже её конец: последние 2,5 минуты или от начала эндинга, если он раньше) и следующая начинается
 *  сама, как после автоперехода */
function skipToNext(player) {
  syncSkips(player);
  const next = $("#avSkipNext");
  if (!next || next.hidden) return;
  next.hidden = true;
  const d = Number(player._duration) || 0;
  const tail = Math.max(NEXT_TAIL_S, Math.ceil(d - nextFrom(player, player._seekKind, d)));
  player._recordCurrentEpisodeComplete({ tail });
  armNextPlay(player, player.playEpisode(player.currentEp + 1));
}
