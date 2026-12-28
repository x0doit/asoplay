/*
 * Виды плеера на странице (П18, js/player/kinds.js), одним сценарием посреди серии. В меню — озвучки всех четырёх видов
 * по адресам кадров (правила player_hosts). Вид играющей выключили в панели: озвучки этого вида уходят из меню сразу,
 * без запроса, играющая — после перехода с неё (настоящий playDub), и из кэша серии тоже; переход — с той же секунды,
 * мимо озвучки того же вида. Вид вернулся — один запрос озвучек серии через паузу до 10 с; «Дубляж AniLibria» (CVH)
 * и «Озвучка AniLibria» (Kodik) — одно имя для _dubKey, и вернувшаяся не подменяет оставшуюся (стенд, тайтл 21).
 * Первая просьба кадра при выключенном виде — player-midway-reload.test.cjs.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ALLOHA, CVH, player, settle } = require('./player-fallback-stub.cjs');

const KODIK = 'https://kodikplayer.com/seria/1/abc/720p';
const VK = 'https://vk.com/video_ext.php?oid=-1&id=2';
// A и B — CVH (играет B), C — Kodik, D — Alloha, E — VK; у A и C общий _dubKey («anilibria»)
const DUBS = [['A', 'Дубляж AniLibria', `${CVH}&a`], ['B', 'Озвучка Amedia', CVH], ['C', 'Озвучка AniLibria', KODIK],
  ['D', 'Озвучка Люб.', ALLOHA], ['E', 'Озвучка AliveDub', VK]];
const URLS = Object.fromEntries(DUBS.map(([, name, url]) => [name, url]));
const LETTER = Object.fromEntries(DUBS.map(([letter, name]) => [name, letter]));

test('mid-episode: the playing kind is turned off in the panel, then it comes back', async () => {
  const players = {}, timers = [], calls = { dubs: [], videos: [] };
  const fresh = DUBS.map(([letter, name]) => ({ name, key: `k2-${letter}` }));
  const frameOf = key => [{ type: 'iframe', url: DUBS.find(([letter]) => key === `k2-${letter}`)[2] }];
  const api = {
    backendSources: async (key, src) => { calls.dubs.push([key, src]); return fresh; },
    backendVideos: async key => { calls.videos.push(key); return frameOf(key); },
  };
  const { p, log } = player(Object.keys(URLS), { api, urls: URLS, globals: { URL,
    site: { players: () => ({ ...players }) },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {} } });
  const menu = () => p.currentDubs.map(d => LETTER[d.label]).join('');
  const menus = [];
  delete p.playDub;  // настоящий playDub (js/player/dub-menu.js): текущая озвучка сменяется в нём
  Object.assign(p, { renderDubs: () => menus.push(menu()), hideOverlay() {},
    createIframe: url => { log.played.push(p.currentDubs[p.currentDubIdx].label); p._iframeEl.src = url; } });
  p.currentDubs.forEach(d => { d.iframeUrl = URLS[d.label]; });
  Object.assign(p, { currentDubIdx: 1, _lastTime: 754 });
  p._iframeEl.src = CVH;
  p._dubsCache = new Map([[1, p.currentDubs], [2, [{ label: 'Озвучка Amedia', _src: 'yummy_anime', iframeUrl: CVH }]]]);
  p._watchKinds();

  players.cvh = 'off_manual';
  p._kindsChanged();
  await settle();
  assert.equal(menus[0], 'BCDE', 'A (CVH) leaves at once, the playing B stays until the switch');
  assert.deepEqual([log.played, p._fallback.at, p._midwayResume.at], [['Озвучка AniLibria'], 754, 754],
    'from the same second, past A of the same kind; Kodik seeks');
  assert.deepEqual([menu(), p.currentDubIdx, p._dubsCache.get(1) === p.currentDubs, p._dubsCache.get(2)],
    ['CDE', 0, true, []], 'B leaves after the switch: the menu and the episodes cache');
  assert.deepEqual([calls.dubs, calls.videos, timers.length], [[], [], 0], 'no request');

  players.cvh = 'on';
  p._kindsChanged();
  assert.equal(timers.length, 1);
  assert.ok(timers[0].ms >= 0 && timers[0].ms < 10_000, `pause ${timers[0].ms}`);
  assert.deepEqual(calls.dubs, [], 'nothing before the pause');
  timers[0].fn();
  await settle();
  assert.deepEqual([calls.dubs, calls.videos], [[['e1', 'yummy_anime']], ['k2-A', 'k2-B']]);
  assert.deepEqual([menu(), p.currentDubIdx, log.played], ['ABCDE', 2, ['Озвучка AniLibria']],
    'A comes back as itself, C stays the same object and plays on');
});
