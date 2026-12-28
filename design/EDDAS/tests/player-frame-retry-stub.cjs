/*
 * Заглушки для проверок кадра с тем же адресом (js/player/frame.js, З44): страницы прод и локальная, окно кадра как
 * в браузере (полный src, cloneNode, replaceWith), плеер с местом кадра и одной озвучкой в кэше серии, настоящее
 * пересоздание кадра (js/player/frame-reload.js) и просьба окна плеера пересоздать его.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { browserModule, harness } = require('./player-harness.cjs');

const { bindFrameReload } = browserModule('js/player/frame-reload.js');
const CVH = 'https://v.yummyani.me/iframeCVH.html?anime_id=1&dubbing_code=2&episode=3';
const OTHER = 'https://v.yummyani.me/iframeCVH.html?anime_id=1&dubbing_code=5&episode=3';
const PROD = { href: 'https://play.animesocial.online/anime/52991', origin: 'https://play.animesocial.online',
  protocol: 'https:', port: '', hostname: 'play.animesocial.online' };
const LOCAL = { href: 'http://127.0.0.1:8787/anime/52991', origin: 'http://127.0.0.1:8787', protocol: 'http:',
  port: '8787', hostname: '127.0.0.1' };
// Страница и начало полного адреса кадра на ней
const PAGES = [['prod', PROD, 'https://play.animesocial.online/player/frame?url='],
  ['local', LOCAL, 'http://localhost:8787/player/frame?url=']];
const base = src => src.split('#')[0];
const flush = () => new Promise(resolve => setImmediate(resolve));
const memoryStorage = () => {
  const data = new Map();
  return { getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => { data.set(k, String(v)); } };
};

/** Элемент страницы без DOM (окно озвучек, слой статуса): дети, слушатели — по одному на событие, классы, стили. */
const element = () => ({ children: [], listeners: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
  setAttribute() {}, querySelector: () => null, appendChild(child) { this.children.push(child); },
  addEventListener(type, fn) { this.listeners[type] = fn; } });

/** Окно кадра, как в браузере: свойство src — полный адрес (относительный — от адреса страницы page), sets — сколько
 *  раз его ставили; cloneNode — новое окно с теми же атрибутами и адресом, replaceWith — оно в box вместо этого. */
function frameElement(box, page, attrs = {}, src = '') {
  const el = { attrs: { ...attrs }, sets: 0, connected: true, contentWindow: {},
    get src() { return src; },
    set src(value) { el.sets += 1; src = new URL(value, page.href).href; },
    setAttribute(k, v) { el.attrs[k] = String(v); }, removeAttribute(k) { delete el.attrs[k]; },
    cloneNode() { return frameElement(box, page, el.attrs, src); },
    replaceWith(other) { box.frame = other; el.connected = false; } };
  return el;
}

/** Плеер на странице page: место кадра #artplayer (box.frame — окно в нём), серия 1 с озвучкой «Озвучка A» (кадр
 *  CVH) в кэше; playEpisode, playDub и createIframe — настоящие. reload каждого createIframe — в calls, «Повторить»
 *  плашек — в retries, forget пересоздания кадра — в forgot (окно плеера в тот миг); nodes — элементы страницы. */
function framed(page, globals = {}) {
  const box = { frame: null, addEventListener() {}, querySelector: s => (s === 'iframe' ? box.frame : null),
    appendChild(node) { box.frame = node; } };
  const nodes = {};
  const p = harness({}, { URL, location: page, $: s => (s === '#artplayer' ? box : (nodes[s] ||= element())),
    document: { createElement: tag => (tag === 'iframe' ? frameElement(box, page) : element()),
      addEventListener() {}, removeEventListener() {} },
    prefs: { getDub: () => null, getFavoriteDub: () => '', setDub() {} }, ...globals });
  const calls = [], retries = [], forgot = [];
  const proto = Object.getPrototypeOf(p);
  delete p.playEpisode;  // настоящий playEpisode: harness заглушил его у экземпляра
  Object.assign(p, {
    currentDubs: [{ label: 'Озвучка A', iframeUrl: CVH }], currentDubIdx: 0, episodes: [{ num: 1, key: 'e1' }],
    status: (m, o) => { if (o?.retry) retries.push(o.retry); },
    closeDubPop() {}, closeEpisodeUnwatchConfirm() {}, _armFallback() {}, _rememberTabEpisode() {}, _chatEpisode() {},
    createIframe(url, opts) { calls.push(opts?.reload === true); return proto.createIframe.call(this, url, opts); },
  });
  p._dubsCache.set(1, p.currentDubs);
  p._frameReload = { message: () => false, ready() {}, forget: () => forgot.push(p._iframeEl) };
  return { p, box, nodes, calls, retries, forgot };
}

/** Настоящее пересоздание кадра у плеера p (сервер жив): переходы посреди серии — в switches; ask() — просьба окна
 *  плеера пересоздать его (кадр уже сказал recover в frame-ready). */
function reloading(p, box) {
  const switches = [];
  p._midwaySwitch = at => { switches.push(at); return true; };
  p._frameReload = bindFrameReload(p, { frameUrl: (src, extra) => p._frameReloadUrl(src, extra),
    probe: () => Promise.resolve(true) });
  const ask = async () => {
    p._frameRecover = true;
    p._frameReload.message({ type: 'asoplay:frame-reload', time: 600, play: true },
      { source: box.frame.contentWindow });
    await flush();
  };
  return { switches, ask };
}

module.exports = { CVH, OTHER, PROD, PAGES, base, flush, memoryStorage, framed, reloading };
