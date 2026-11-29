/*
 * Настройки плеера: порядок источников (из панели Anime Social, пока его нет — прежний) и громкость с хранилищем
 * стороннего кадра — страница держит их в localStorage и передаёт каждому новому кадру в якоре адреса.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as site from "../shared/site.js";

// Порядок, в котором плеер перебирает источники: из панели Anime Social, а пока он не пришёл — прежний
const DEFAULT_SOURCE_ORDER = ["yummy_anime", "oldyummy", "animego", "yummy_anime_org",
                              "dreamcast", "anilibria", "anilibme", "sameband"];

/** Порядок, в котором плеер перебирает источники: из панели Anime Social (site.sourceOrder), а пока он не пришёл —
 *  прежний DEFAULT_SOURCE_ORDER */
export function sourcePriority() {
  const order = site.sourceOrder();
  return order.length ? order : DEFAULT_SOURCE_ORDER;
}

// Player frames served from our own origin run sandboxed with no storage, so
// the page keeps the volume (and the volume keys a third-party player saves)
// and hands them to every new frame in its URL fragment.
const PLAYER_VOLUME_KEY = "av_player_volume";
const FRAME_STORAGE_KEY = "av_frame_storage";
export const playerVolume = {
  /** Объект из localStorage по ключу key; пусто, массив, не объект или сбой — null */
  _read(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "null");
      return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch (_) { return null; }
  },
  /** Сохранённая громкость { volume, muted } — если volume число от 0 до 1, иначе null; muted — только при true */
  load() {
    const saved = this._read(PLAYER_VOLUME_KEY);
    const volume = saved?.volume;
    return typeof volume === "number" && volume >= 0 && volume <= 1
      ? { volume, muted: saved.muted === true } : null;
  },
  /** Сохранить громкость: принимает { volume, muted } нашего кадра и данные volume_change от Kodik (число или
   *  объект с volume). muted сохраняется, только если true. Громкость не число от 0 до 1 — ничего; сбой хранилища
   *  — молча */
  save(value) {
    const volume = typeof value === "number" ? value : value?.volume;
    if (typeof volume !== "number" || !(volume >= 0 && volume <= 1)) return;
    try { localStorage.setItem(PLAYER_VOLUME_KEY, JSON.stringify({ volume, muted: value?.muted === true })); }
    catch (_) {}
  },
  /** Хранилище стороннего кадра для хоста host — в localStorage страницы: до 6 записей, ключ до 100 знаков,
   *  значение — строка до 2048; записей не осталось — хост убирается. Хостов не больше 12, старые вон. Нет хоста
   *  или записи не объект — ничего; сбой хранилища — молча */
  rememberStorage(host, entries) {
    if (!host || !entries || typeof entries !== "object") return;
    const kept = {};
    for (const [key, value] of Object.entries(entries).slice(0, 6)) {
      if (key.length <= 100 && typeof value === "string" && value.length <= 2048) kept[key] = value;
    }
    const all = this._read(FRAME_STORAGE_KEY) || {};
    delete all[host];
    if (Object.keys(kept).length) all[host] = kept;
    const hosts = Object.keys(all);
    hosts.slice(0, Math.max(0, hosts.length - 12)).forEach(old => delete all[old]);
    try { localStorage.setItem(FRAME_STORAGE_KEY, JSON.stringify(all)); } catch (_) {}
  },
  /** Якорь адреса кадра #asoplay=…: сохранённая громкость, хранилище кадра для хоста host и extra — что ещё
   *  передать кадру: качество и скорость пересоздаваемого кадра (js/player/frame-reload.js) */
  fragment(host, extra = {}) {
    const stored = this._read(FRAME_STORAGE_KEY)?.[host];
    const handoff = { ...this.load(), storage: stored && typeof stored === "object" ? stored : {}, ...extra };
    return `#asoplay=${encodeURIComponent(JSON.stringify(handoff))}`;
  },
};
