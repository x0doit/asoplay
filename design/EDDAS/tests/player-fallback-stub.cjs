/*
 * Заглушки для проверок перехода к другому плееру (js/player/fallback.js): плеер серии с озвучками, кадр — один
 * элемент со слушателями load, сообщение кадра об ошибке.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { harness } = require('./player-harness.cjs');

const ERROR = { type: 'asoplay:frame-error', reason: 'not_found', played: false };
const dub = (label, src = 'yummy_anime') => ({ label, _sourceKey: `k-${label}`, _src: src });
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };

/** Плеер серии 1 с озвучками labels у yummy_anime. Кадр — один элемент: playDub после ответа сервера меняет ему адрес
 *  (urls[подпись] или свой у каждой озвучки) и помнит, что включил; другой источник — alt(skip). load() — документ
 *  кадра загрузился (слушатели load, с once — один раз), pause() — прошли паузы после него (таймеры), loaded() — то и
 *  другое. Плашки — в log.notices, их время — в log.ms */
function player(labels, { alt = async () => null, api = {}, urls = {}, noVideo = [] } = {}) {
  const timers = [];
  const p = harness(api, { setTimeout: fn => timers.push(fn) });
  const log = { played: [], notices: [], ms: [], unavailable: 0, statuses: [], skips: [] };
  const frameOf = label => urls[label] || `/player/frame?url=${encodeURIComponent(label)}`;
  const frame = { src: frameOf(labels[0]), listeners: [],
    addEventListener(type, fn, opts) { if (type === 'load') this.listeners.push({ fn, once: !!opts?.once }); } };
  Object.assign(p, {
    episodes: [{ num: 1, key: 'e1' }, { num: 2, key: 'e2' }], currentEp: 0, _activeSource: 'yummy_anime',
    currentDubs: labels.map(label => dub(label)), currentDubIdx: 0, _iframeEl: frame,
    renderDubs() {}, status: m => log.statuses.push(m),
    _flashPlayerNotice: (text, danger, ms) => { log.notices.push(text); log.ms.push(ms); },
    renderUnavailable: () => { log.unavailable += 1; },
    // Как настоящий playDub: у озвучек из noVideo видео нет — сам уходит в следующий переход, без кадра (false)
    playDub: async i => {
      await null;  // ответ сервера
      p.currentDubIdx = i;
      log.played.push(p.currentDubs[i].label);
      if (noVideo.includes(p.currentDubs[i].label)) { p._fallbackNext(); return false; }
      p._iframeEl.src = frameOf(p.currentDubs[i].label);
      return true;
    },
    _tryAlternativeSourceForEpisode: async (num, reqId, skip) => { log.skips.push([...skip]); return alt(skip); },
  });
  const load = () => {
    const fired = frame.listeners;
    frame.listeners = fired.filter(l => !l.once);
    fired.forEach(l => l.fn());
  };
  const pause = async () => { timers.splice(0).forEach(fn => fn()); await settle(); };
  return { p, log, load, pause, loaded: async () => { load(); await pause(); } };
}

/** Кадр шлёт data, и все переходы, что оно вызвало, доходят до конца */
async function frameError(p, data = ERROR) {
  p._handleFrameErrorMessage(data);
  await settle();
}

module.exports = { ERROR, dub, player, frameError };
