/*
 * Кнопки поверх видео (жалобы №6 и #25). «Пропустить опенинг» — на 85 с вперёд в первые 6 минут серии. «Следующая
 * серия» — во весь экран в последние 2,5 минуты: серия отмечается досмотренной, следующая начинается сама, как после
 * автоперехода (js/player/next-play.js), и полный экран остаётся. Времён опенинга и эндинга у источников нет — окна
 * по позиции плеера. Кнопки — только кадрам, которые страница перематывает и чьё время знает: нашему (CVH, VK) — обе,
 * Kodik — только «Следующая серия», над его кнопками (свою «Пропустить опенинг» он показывает сам, решение 24.12),
 * другим кадрам — никаких. Разметка — в каркасе страницы (js/app/anime-shell-html.js), место и вид —
 * css/title/08-player-skip.css; сверка — на каждой точке просмотра (js/player/progress.js), перемотке Kodik
 * (js/player/autonext.js: на паузе он шлёт только её), смене серии (js/player/episodes.js) и новом кадре
 * (js/player/frame.js).
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $ } from "../app/base.js";
import { armNextPlay } from "./next-play.js";

const SKIP_AHEAD_S = 85;   // «Пропустить опенинг»: на столько вперёд — опенинг обычно около полутора минут
const SKIP_UNTIL_S = 360;  // и видна, пока позиция меньше: опенинг бывает и после пролога
const NEXT_TAIL_S = 150;   // «Следующая серия» — последние 2,5 минуты: эндинг обычно начинается минуты за две до конца

/** Сверить кнопки с плеером. Позиция и длина серии известны (длина больше 30 с), кадр — по виду перемотки:
 *  «Пропустить опенинг» — нашему кадру, пока позиция меньше 6 минут, перемотка не заходит в последние 2,5 минуты и в
 *  этом запросе серии её ещё не нажимали; «Следующая серия» — нашему кадру и Kodik в последние 2,5 минуты, не на
 *  последней серии (видна только во весь экран — правило CSS). У Kodik — своё место (is-kodik). Разметки нет —
 *  ничего; нажатия ставятся один раз на плеер */
export function syncSkips(player) {
  const layer = $("#avSkips"), op = $("#avSkipOp"), next = $("#avSkipNext");
  if (!layer || !op || !next) return;
  if (op._player !== player) {
    op._player = player;
    op.onclick = () => skipOpening(player);
    next.onclick = () => skipToNext(player);
  }
  const kind = player._seekKind;
  const t = Number(player._lastTime) || 0, d = Number(player._duration) || 0;
  const known = d > 30 && t > 0;
  op.hidden = !(kind === "frame" && known && t < SKIP_UNTIL_S && t + SKIP_AHEAD_S < d - NEXT_TAIL_S
    && player._skippedReq !== player._reqId);
  next.hidden = !((kind === "frame" || kind === "kodik") && known && t >= d - NEXT_TAIL_S
    && player.currentEp < player.episodes.length - 1);
  layer.classList.toggle("is-kodik", kind === "kodik");
}

/** «Пропустить опенинг»: сначала сверка — кнопка могла устареть (новый кадр, окно прошло); затем на 85 с вперёд от
 *  позиции плеера, и до новой загрузки серии кнопки нет */
function skipOpening(player) {
  syncSkips(player);
  const op = $("#avSkipOp");
  if (!op || op.hidden) return;
  player._skippedReq = player._reqId;
  op.hidden = true;
  player._seekPlayer(Math.floor(player._lastTime) + SKIP_AHEAD_S);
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
