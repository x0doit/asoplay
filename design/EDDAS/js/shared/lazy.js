/*
 * Ленивые части сайта — одной волной. Тема (core/functions/theme_build.py) кладёт в оболочку рядом с importmap
 * таблицу #av-lazy-parts: адрес модуля, который сайт берёт через import(), → адреса с версией всех модулей его части
 * (он сам и то, что он тянет статическими импортами, кроме уже загруженного страницей). Перед import() помощник ставит
 * на всю часть <link rel="modulepreload">: браузер берёт её разом, а не по ступенькам импортов (профиль — 8 модулей в
 * 4 ступеньки, друзья — 6 в 3).
 *
 * lazy(spec, base, load, {background, still}): spec — путь модуля от base (import.meta.url того, кто зовёт), load —
 * сам import() строкой (его видят тема и сторож tools/guard/theme_versions.py). Не загрузился — по действию человека
 * просьба перезагрузить (site.askReload: сайт обновился, а вкладка открыта до выпуска), в фоне — молча; ответ null.
 * Пока модуль шёл, человек ушёл (still() — false) — тоже null: поздний модуль ничего не рисует.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { askReload } from "./site.js";

let table = null;
const linked = new Set();

/** Таблица частей из оболочки; её нет или она не читается — частей нет (import() грузит по ступенькам, как раньше). */
function parts() {
  if (table === null) {
    try {
      table = JSON.parse(document.getElementById("av-lazy-parts")?.textContent || "{}") || {};
    } catch (_) {
      table = {};
    }
  }
  return table;
}

/** Часть модуля spec (путь от base) — ссылками modulepreload в <head>, каждый адрес один раз за жизнь страницы. */
export function preloadPart(spec, base) {
  const key = new URL(spec, base).pathname;
  for (const href of parts()[key] || []) {
    if (linked.has(href)) continue;
    linked.add(href);
    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.href = href;
    document.head.append(link);
  }
}

/** Ленивая часть: сначала вся одной волной (preloadPart), затем load(). Модуль или null — не загрузился или пока
 *  грузился, человек ушёл (still). */
export async function lazy(spec, base, load, { background = false, still = () => true } = {}) {
  preloadPart(spec, base);
  let mod;
  try {
    mod = await load();
  } catch (_) {
    if (!background) askReload();
    return null;
  }
  return still() ? mod : null;
}
