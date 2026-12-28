/*
 * Кнопки поверх видео (жалобы №6 и #25, шаг 3 поиска опенинга) — AsoPlayer.skips (js/player/library.js): здесь —
 * какие кнопки и где, рисует и нажимает их виджет. «Пропустить опенинг» — только по точным временам опенинга (решение
 * 25.12), «Следующая серия» — во весь экран: серия досмотрена, следующая начинается сама, как после автоперехода
 * (js/player/next-play.js). Края — по цепочке js/player/skip-chain.js (своя разметка Kodik, поправки зрителей, разметка
 * другой озвучки, поиск по звуку); нет никаких — опенинга нет, «Следующая серия» — последние 2,5 минуты. Пока видна
 * кнопка Kodik — нашего опенинга нет; отрезок «Пропустить» Kodik (js/player/kodik-skips.js) главнее. Над кнопкой —
 * «Неточно?» (js/player/skip-fix.js), с его окном кнопок нет. Кнопки — нашему кадру и Kodik; место — над панелью
 * кадра: замер кадра библиотеки (js/player/remote.js), у Kodik — над его кнопками (решение 24.12); панели не видно —
 * CSS виджета (css/title/08-player-skip.css). Сверка — на точках просмотра, перемотке Kodik, смене серии, новом кадре,
 * сообщениях моста, смене панели и ответах на запросы краёв.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $ } from "../app/base.js";
import { armNextPlay } from "./next-play.js";
import { askForeignMarks, foreignSpan, ownSpan } from "./kodik-marks.js";
import { askSkipTimes, skipAnswer } from "./skip-times.js";
import { kodikSkipParts } from "./kodik-skips.js";
import { NEXT_TAIL_S, chainEdges } from "./skip-chain.js";
import { skipFixOpen, syncSkipFix } from "./skip-fix.js";
import { librarySkips } from "./library.js";
import { framePanel, onFramePanel } from "./remote.js";

// Kodik: его кнопки отрезков (38 px) — в 42 px над его панелью (30 px в 9 px от низа), правый край в 9 px; наши — над
// ними, как над панелью высотой 110 px
const KODIK_PANEL = { right: 9, bottom: 9, height: 110 };
const SKIP_GAP = 12;  // зазор над панелью, как у AsoPlayer.skips
const SKIP_ICONS = { opening: "fas fa-forward", skip: "fas fa-forward", next: "fas fa-forward-step" };
let skipsMounted = null;  // виджет страницы: { box, player, widget, emit, panelKey, dataKey, data }

/** Края кнопок текущего кадра при длине серии d (js/player/skip-chain.js) */
function playerEdges(player, d) {
  const spans = get => ({ opening: get(player, "opening", d), ending: get(player, "ending", d) });
  return chainEdges({ d, kodikFrame: player._seekKind === "kodik", own: spans(ownSpan), foreign: spans(foreignSpan),
    answer: skipAnswer(player, d) });
}

/** Панель, над которой кнопки: у Kodik — его кнопки, у кадра библиотеки — его замер; панели не видно — null (по CSS) */
function skipPanel(player) {
  return player._seekKind === "kodik" ? KODIK_PANEL : framePanel(player);
}

/** Виджет кнопок плеера в слое box — один на страницу: новый слой (каркас перерисован) или плеер — новый виджет.
 *  Источник виджета — время и длина серии плеера, перемотка — его _seekPlayer, события — от сверки */
function skipsFor(player, box) {
  if (skipsMounted?.box === box && skipsMounted.player === player) return skipsMounted;
  skipsMounted?.widget.destroy();
  const listeners = { timeupdate: [], panelchange: [] };
  const source = {
    get time() { return Number(player._lastTime) || 0; },
    get duration() { return Number(player._duration) || 0; },
    get panel() { return skipPanel(player); },
    seek: (t) => player._seekPlayer(t),
    on: (name, fn) => {
      listeners[name]?.push(fn);
      return () => { if (listeners[name]) listeners[name] = listeners[name].filter((f) => f !== fn); };
    },
  };
  box.classList.toggle("is-placed", false);
  skipsMounted = { box, player, panelKey: "", dataKey: "", data: null,
    emit: (name) => listeners[name].forEach((fn) => fn()),
    widget: librarySkips(box, source, { icons: SKIP_ICONS, onNext: () => skipToNext(player) }) };
  onFramePanel(player, () => syncSkips(player));
  return skipsMounted;
}

/** Место «Неточно?» и окна поправки по панели кадра: класс is-placed и переменные слоя для
 *  css/title/09-player-skip-fix.css (кнопки виджет ставит сам, по тому же panel); панель сменилась — виджету
 *  panelchange */
function placeSkips(skips, panel) {
  const key = panel ? [panel.right, panel.bottom, panel.height].join() : "";
  if (key === skips.panelKey) return;
  skips.panelKey = key;
  skips.box.classList.toggle("is-placed", !!panel);
  if (panel) {
    skips.box.style.setProperty("--sp-skip-right", `${panel.right}px`);
    skips.box.style.setProperty("--sp-skip-bottom", `${panel.bottom + panel.height + SKIP_GAP}px`);
  }
  skips.emit("panelchange");
}

/** Видимые сейчас кнопки виджета (атрибут hidden; «Следующую серию» вне полного экрана прячет ещё и CSS): op — кнопка
 *  отрезка с нашим опенингом, а не с отрезком Kodik */
function shownButtons(box, parts, t) {
  const part = box.querySelector(".ap-skip-part"), next = box.querySelector(".ap-skip-next");
  const onSegment = parts.some(s => s.kind === "skip" && t >= s.from && t < s.to);
  return { op: !!part && !part.hidden && !onSegment, next: !!next && !next.hidden };
}

/** Сверить кнопки с плеером — нашему кадру и Kodik (кадр — по виду перемотки). «Пропустить опенинг» — с начала до
 *  конца опенинга цепочки (длина серии сверена с точностью ±1 с), на странице и во весь экран; пока видна кнопка
 *  Kodik — нет, на отрезке «Пропустить» — кнопка отрезка. «Следующая серия» — когда длина серии больше 30 с, с начала
 *  эндинга до конца, не на последней серии (видна только во весь экран — правило виджета). Окно «Неточно?» открыто —
 *  кнопок нет. Заодно — запросы краёв (по одному на кадр) и «Неточно?» */
export function syncSkips(player) {
  const box = $("#avSkips");
  if (!box) return;
  const again = () => syncSkips(player);
  askForeignMarks(player, again);
  askSkipTimes(player, again);
  const skips = skipsFor(player, box);
  const kind = player._seekKind, ours = kind === "frame" || kind === "kodik";
  const t = Number(player._lastTime) || 0, d = Number(player._duration) || 0;
  const edges = ours && d > 30 ? playerEdges(player, d) : null;
  const open = skipFixOpen(player);
  const parts = open ? [] : kodikSkipParts(player, d);
  const opening = edges && !open && !player._kodikSkipShown ? edges.op : null;
  if (opening) parts.push({ from: opening.at, to: opening.to, kind: "opening" });  // отрезки Kodik — первыми
  const data = { segments: parts,
    next: edges && !open && player.currentEp < player.episodes.length - 1 ? { at: edges.ed.at } : null };
  placeSkips(skips, skipPanel(player));
  const key = JSON.stringify(data);
  if (key !== skips.dataKey) {  // новые данные сбросили бы нажатую кнопку виджета — только при смене
    Object.assign(skips, { dataKey: key, data });
    skips.widget.set(data);
  }
  skips.emit("timeupdate");
  syncSkipFix(player, edges, again, shownButtons(box, parts, t));
}

/** «Следующая серия» (onNext виджета): сначала сверка — серия могла смениться или окно пройти; затем серия
 *  отмечается досмотренной (окно кнопки — уже её конец: последние 2,5 минуты или от начала эндинга, если он раньше) и
 *  следующая начинается сама, как после автоперехода */
function skipToNext(player) {
  syncSkips(player);
  const next = skipsMounted?.player === player ? skipsMounted.data?.next : null, t = Number(player._lastTime) || 0;
  if (!next || !(t > 0 && t >= next.at)) return;
  const d = Number(player._duration) || 0;
  player._recordCurrentEpisodeComplete({ tail: Math.max(NEXT_TAIL_S, Math.ceil(d - next.at)) });
  armNextPlay(player, player.playEpisode(player.currentEp + 1));
}

/** Снять кнопки плеера: плеер разобран */
export function dropSkips(player) {
  if (skipsMounted?.player !== player) return;
  skipsMounted.widget.destroy();
  skipsMounted = null;
}
