/*
 * Кнопки поверх видео (жалобы №6 и #25). «Пропустить опенинг» — только по точному времени опенинга (решение 25.12):
 * у Kodik со своей разметкой опенинг показывает его кнопка, а кадру без своего опенинга — нашему (CVH, VK) и Kodik —
 * время даёт разметка другой озвучки Kodik той же серии (#25 (ii), js/player/kodik-marks.js); её нет — нашей кнопки
 * нет. «Следующая серия» — во весь экран: серия отмечается досмотренной, следующая начинается сама, как после
 * автоперехода (js/player/next-play.js), и полный экран остаётся; видна с начала эндинга своей разметки Kodik, иначе
 * чужой, иначе — последние 2,5 минуты. Кнопки — только кадрам, которые страница перематывает и чьё время знает:
 * нашему (CVH, VK) и Kodik, над его кнопками (решение 24.12). Разметка — в каркасе (js/app/anime-shell-html.js),
 * место и вид — css/title/08-player-skip.css; сверка — на каждой точке просмотра (js/player/progress.js), перемотке
 * Kodik (js/player/autonext.js: на паузе он шлёт только её), смене серии (js/player/episodes.js), новом кадре
 * (js/player/frame.js), сообщениях моста (js/player/frame-messages.js) и ответе на запрос чужой разметки.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $ } from "../app/base.js";
import { armNextPlay } from "./next-play.js";
import { askForeignMarks, foreignSpan, kodikEnding } from "./kodik-marks.js";

const NEXT_TAIL_S = 150;   // «Следующая серия» — последние 2,5 минуты: эндинг обычно начинается минуты за две до конца

/** С какой секунды серии длиной d видна «Следующая серия» у кадра вида kind: со своего эндинга Kodik, иначе с чужого
 *  эндинга, иначе за 2,5 минуты до конца */
function nextFrom(player, kind, d) {
  const ending = (kind === "kodik" ? kodikEnding(player, d) : null) || foreignSpan(player, "ending", d);
  return ending ? ending[0] : d - NEXT_TAIL_S;
}

/** Сверить кнопки с плеером — нашему кадру и Kodik (кадр — по виду перемотки). «Пропустить опенинг» — по чужому
 *  опенингу [a, b]: с a + 1 до b − 1 (длина серии сверена с точностью ±1 с), на странице и во весь экран; пока видна
 *  кнопка Kodik — скрыта. «Следующая серия» — когда позиция и длина серии известны (длина больше 30 с), с nextFrom до
 *  конца, не на последней серии (видна только во весь экран — правило CSS). У Kodik — своё место (is-kodik). Заодно —
 *  запрос чужой разметки (один на кадр, askForeignMarks). Нажатия ставятся один раз на плеер */
export function syncSkips(player) {
  const layer = $("#avSkips"), op = $("#avSkipOp"), next = $("#avSkipNext");
  if (!layer || !op || !next) return;
  if (next._player !== player) {
    next._player = player;
    next.onclick = () => skipToNext(player);
    op.onclick = () => skipOpening(player);
  }
  askForeignMarks(player, () => syncSkips(player));
  const kind = player._seekKind, ours = kind === "frame" || kind === "kodik";
  const t = Number(player._lastTime) || 0, d = Number(player._duration) || 0;
  const opening = ours && !player._kodikSkipShown ? foreignSpan(player, "opening", d) : null;
  op.hidden = !(opening && t >= opening[0] + 1 && t < opening[1] - 1);
  next.hidden = !(ours && d > 30 && t > 0 && t >= nextFrom(player, kind, d)
    && player.currentEp < player.episodes.length - 1);
  layer.classList.toggle("is-kodik", kind === "kodik");
}

/** «Пропустить опенинг»: сначала сверка — позиция могла уйти; затем перемотка на последнюю секунду опенинга */
function skipOpening(player) {
  syncSkips(player);
  const op = $("#avSkipOp"), opening = foreignSpan(player, "opening", Number(player._duration) || 0);
  if (!op || op.hidden || !opening) return;
  op.hidden = true;
  player._seekPlayer(opening[1] - 1);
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
