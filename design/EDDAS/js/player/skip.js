/*
 * Кнопки поверх видео (жалобы №6 и #25, шаг 3 поиска опенинга). «Пропустить опенинг» — только по точным временам
 * опенинга (решение 25.12), «Следующая серия» — во весь экран: серия отмечается досмотренной, следующая начинается
 * сама, как после автоперехода (js/player/next-play.js), и полный экран остаётся. Края — по цепочке
 * js/player/skip-chain.js: своя разметка Kodik озвучки, поправки зрителей, разметка другой озвучки Kodik той же серии
 * (js/player/kodik-marks.js), свой поиск по звуку (js/player/skip-times.js); нет никаких — нашей кнопки опенинга
 * нет, а «Следующая серия» видна последние 2,5 минуты. У Kodik со своей разметкой опенинг показывает его кнопка, пока
 * она видна — нашей нет, как и на отрезке «Пропустить» Kodik (js/player/kodik-skips.js). Над видимой кнопкой —
 * «Неточно?» (js/player/skip-fix.js). Кнопки — только кадрам, которые страница перематывает и чьё время знает: нашему
 * (CVH, VK) и Kodik, над его кнопками (решение 24.12). Разметка — в каркасе (js/app/anime-shell-html.js), место и вид —
 * css/title/08-player-skip.css; сверка — на каждой точке просмотра (js/player/progress.js), перемотке Kodik
 * (js/player/autonext.js: на паузе он шлёт только её), смене серии (js/player/episodes.js), новом кадре
 * (js/player/frame.js), сообщениях моста (js/player/frame-messages.js) и ответах на запросы краёв.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $ } from "../app/base.js";
import { armNextPlay } from "./next-play.js";
import { askForeignMarks, foreignSpan, ownSpan } from "./kodik-marks.js";
import { askSkipTimes, skipAnswer } from "./skip-times.js";
import { kodikSkipAt, syncKodikSkip } from "./kodik-skips.js";
import { NEXT_TAIL_S, chainEdges } from "./skip-chain.js";
import { syncSkipFix } from "./skip-fix.js";

/** Края кнопок текущего кадра при длине серии d (js/player/skip-chain.js) */
function playerEdges(player, d) {
  const spans = get => ({ opening: get(player, "opening", d), ending: get(player, "ending", d) });
  return chainEdges({ d, kodikFrame: player._seekKind === "kodik", own: spans(ownSpan), foreign: spans(foreignSpan),
    answer: skipAnswer(player, d) });
}

/** Сверить кнопки с плеером — нашему кадру и Kodik (кадр — по виду перемотки). «Пропустить опенинг» — с начала до
 *  конца опенинга цепочки (длина серии сверена с точностью ±1 с), на странице и во весь экран; пока видна кнопка
 *  Kodik или идёт отрезок «Пропустить» (js/player/kodik-skips.js) — скрыта. «Следующая серия» — когда позиция и
 *  длина серии известны (длина больше 30 с), с начала эндинга до конца, не на последней серии (видна только во весь
 *  экран — правило CSS). У Kodik — своё место (is-kodik). Заодно — запросы краёв (по одному на кадр), «Неточно?» и
 *  кнопка отрезка. Нажатия ставятся один раз на плеер */
export function syncSkips(player) {
  const layer = $("#avSkips"), op = $("#avSkipOp"), next = $("#avSkipNext");
  if (!layer || !op || !next) return;
  if (next._player !== player) {
    next._player = player;
    next.onclick = () => skipToNext(player);
    op.onclick = () => skipOpening(player);
  }
  const again = () => syncSkips(player);
  askForeignMarks(player, again);
  askSkipTimes(player, again);
  const kind = player._seekKind, ours = kind === "frame" || kind === "kodik";
  const t = Number(player._lastTime) || 0, d = Number(player._duration) || 0;
  const edges = ours && d > 30 ? playerEdges(player, d) : null;
  const seg = kodikSkipAt(player, t, d);
  const opening = edges && !player._kodikSkipShown && !seg ? edges.op : null;
  op.hidden = !(opening && t >= opening.at && t < opening.to);
  next.hidden = !(edges && t > 0 && t >= edges.ed.at && player.currentEp < player.episodes.length - 1);
  layer.classList.toggle("is-kodik", kind === "kodik");
  syncSkipFix(player, edges, again);
  syncKodikSkip(player, player._skipFix ? null : seg, again);  // окно «Неточно?» открыто — кнопок нет
}

/** «Пропустить опенинг»: сначала сверка — позиция могла уйти; затем перемотка на конец опенинга цепочки */
function skipOpening(player) {
  syncSkips(player);
  const op = $("#avSkipOp"), opening = playerEdges(player, Number(player._duration) || 0).op;
  if (!op || op.hidden || !opening) return;
  op.hidden = true;
  player._seekPlayer(opening.to);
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
  const tail = Math.max(NEXT_TAIL_S, Math.ceil(d - playerEdges(player, d).ed.at));
  player._recordCurrentEpisodeComplete({ tail });
  armNextPlay(player, player.playEpisode(player.currentEp + 1));
}
