/*
 * Живые сетки: пометки тайтлов из панели Anime Social (av:site) в открытых сетках без перезагрузки. Сетка встаёт в
 * список со своей загрузкой и перерисовкой из уже загруженного. Скрыли тайтл — его карточка уходит сразу, а сетку, где
 * карточек стало меньше (загруженного не хватило), вид перечитывает свежим ответом сервера, мимо кеша браузера; сняли
 * скрытие — перечитываются все открытые сетки каталога. Карусель главной перестраивается и на 18+ и закреплённые, а
 * новый закреплённый тайтл она дочитывает сама. Перечитывание — после паузы 0,3–3 с, чтобы вкладки не пришли разом, и
 * одно на сетку: рисует только последняя загрузка и только пока сетка на странице, сбой оставляет показанное. Сетки,
 * ушедшие со страницы, выпадают из списка.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as site from "../shared/site.js";

// Контейнер → { keys, redraw, load, unhide, seq, timer }: что из av:site его касается, перерисовка (true — нужно
// перечитать), загрузка вида, перечитывать ли при снятом скрытии, номер последней загрузки, ждущее перечитывание
const grids = new Map();
let hidden = null;  // скрытые на прошлой правке — по ним видно, что скрытие сняли; null — av:site ещё не слушаем

/** Сетки, ушедшие со страницы, — из списка */
function prune() {
  for (const el of grids.keys()) if (!el.isConnected) grids.delete(el);
}

/** Загрузка сетки el, fresh — мимо кеша браузера; рисовать ей можно, только пока она последняя, а сетка на странице и
 *  в списке */
function run(el, entry, fresh) {
  const seq = ++entry.seq;
  return entry.load(fresh, () => seq === entry.seq && el.isConnected && grids.get(el) === entry);
}

/** Перечитать сетку после паузы 0,3–3 с, как переподключение по коду 1012; уже ждёт — правка войдёт в то же */
function later(el, entry) {
  if (entry.timer) return;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (grids.get(el) === entry && el.isConnected) run(el, entry, true);
  }, 300 + Math.random() * 2700);
}

/** Правка панели: затронутые сетки перерисовываются из загруженного; не хватило его или сняли скрытие — перечитать */
function onSite(e) {
  const { changed } = e.detail;
  prune();
  const now = site.hiddenIds();
  const unhidden = changed.has("hidden") && [...hidden].some(id => !now.has(id));
  hidden = now;
  for (const [el, entry] of grids) {
    if (!entry.keys.some(key => changed.has(key))) continue;
    if (entry.redraw() || (unhidden && entry.unhide)) later(el, entry);
  }
}

/** Поставить контейнер el в список (keys, redraw, load, unhide — как в записи списка) и начать слушать av:site */
function watch(el, { keys, redraw, load = null, unhide = false }) {
  prune();
  if (!hidden) {
    hidden = site.hiddenIds();
    document.addEventListener("av:site", onSite);
  }
  const entry = { keys, redraw, load, unhide: unhide && !!load, seq: 0, timer: null };
  grids.set(el, entry);
  return entry;
}

/** Сетка карточек el: первая загрузка load(false, isCurrent) — сразу, её обещание и возвращается; redraw() — из
 *  загруженного. Скрыли тайтл — перерисовка, а если карточек стало меньше — перечитывание; сняли скрытие —
 *  перечитывание. Без load — только перерисовка */
export function liveGrid(el, { load = null, redraw }) {
  const count = () => el.querySelectorAll(".av-card").length;
  const entry = watch(el, { keys: ["hidden"], load, unhide: true, redraw: () => {
    const before = count();
    redraw();
    return !!load && count() < before;
  } });
  return load ? run(el, entry, false) : Promise.resolve();
}

/** Сетка из одного списка: read(fresh) — список, draw(list) — нарисовать, fail(e) — сбой первой загрузки; сбой
 *  перечитывания оставляет показанное */
export function liveCards(el, { read, draw, fail }) {
  let data = null;
  return liveGrid(el, {
    redraw: () => { if (data) draw(data); },
    load: async (fresh, isCurrent) => {
      try {
        const next = await read(fresh);
        if (isCurrent()) draw(data = next);
      } catch (e) { if (isCurrent() && !(fresh && data)) fail(e); }
    },
  });
}

/** Карусель главной el: redraw() перестраивает её из загруженного и говорит, нужна ли загрузка; load(true, isCurrent)
 *  — после паузы. Скрытые, 18+ и закреплённые; проверка и сразу: правка могла прийти, пока карусель грузилась */
export function liveHero(el, { load, redraw }) {
  const entry = watch(el, { keys: ["hidden", "adult", "pinned"], load, redraw });
  if (redraw()) later(el, entry);
}
