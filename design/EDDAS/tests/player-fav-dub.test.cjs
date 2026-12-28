/*
 * Любимая озвучка в плеере (js/player/dubs.js) и js/shared/dub-names.js: место в порядке выбора, совпадение имени,
 * свой плеер первым.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { browserModule, harness } = require('./player-harness.cjs');

const names = browserModule('js/shared/dub-names.js');
const dub = label => ({ label, iframeUrl: 'https://site.yummyani.me/iframecvh.html?id=1' });
const with_ = (saved, favorite, extra = {}) => ({ prefs: { getDub: () => saved, getFavoriteDub: () => favorite }, ...extra });

test('the favourite plays when the title has no choice of its own', () => {
  const p = harness({}, with_(null, 'AniLibria'));
  assert.equal(p._pickDubIndex([dub('Озвучка SHIZA Project'), dub('Озвучка AniLibria.TV')]), 1);
  assert.equal(p._sessionDubKey, 'anilibria tv');  // следующие серии вкладки идут за ней
});

test('a dub chosen by hand on the title beats the favourite; when absent the favourite comes next', () => {
  const dubs = [dub('Озвучка SHIZA Project'), dub('Озвучка AniDub'), dub('Озвучка AniLibria')];
  assert.equal(harness({}, with_('anidub', 'AniLibria'))._pickDubIndex(dubs), 1);
  assert.equal(harness({}, with_('jam', 'AniLibria'))._pickDubIndex(dubs), 2);
});

test('without a favourite in the episode the first voice-over plays, never its subtitles', () => {
  assert.equal(harness({}, with_(null, 'AniLibria'))._pickDubIndex([dub('Субтитры AniLibria'), dub('Озвучка AniDub')]), 1);
  assert.equal(harness({}, with_(null, ''))._pickDubIndex([dub('Субтитры Crunchyroll'), dub('Озвучка JAM')]), 1);
});

test('an exact name wins; the start of words counts only when one dub fits', () => {
  assert.equal(names.favoriteIndex([dub('Озвучка Jam Club'), dub('Озвучка JAM')], 'JAM'), 1);
  assert.equal(names.favoriteIndex([dub('Озвучка AniDub'), dub('Озвучка Jam Club')], 'Jam'), 1);
  assert.equal(names.favoriteIndex([dub('Озвучка Jam Club'), dub('Озвучка Jam Studio')], 'Jam'), -1);
  assert.equal(names.favoriteIndex([dub('Озвучка AniLibria')], 'AniLibria.TV'), 0);
  assert.equal(names.favoriteIndex([dub('Озвучка AniLibria')], ''), -1);
  assert.equal(names.favoriteIndex([dub('Озвучка Anilibria Fan')], 'Ani'), -1);  // слово целиком, не буквы
});

test('the name for comparison did not change: titles keep the dubs saved before', () => {
  assert.equal(names.normDubName('Озвучка AniLibria.TV (RU)'), 'anilibria tv');
  assert.equal(names.normDubName('Субтитры [ТВ] Crunchyroll'), 'crunchyroll');
  assert.equal(names.normDubName('Дубляж SHIZA Project'), 'shiza project');
  assert.equal(harness()._dubKey(dub('Субтитры AniLibria')), 'sub:anilibria');
});

test('teams with a player of their own map to their sources', () => {
  assert.equal(names.ownSource('AniLibria.TV'), 'anilibria');
  assert.equal(names.ownSource('SameBand'), 'sameband');
  assert.equal(names.ownSource('Studio Band'), 'sameband');
  assert.equal(names.ownSource('SHIZA Project'), '');
  assert.equal(names.ownSource(''), '');
});

const order = ['yummy_anime', 'oldyummy', 'anilibria', 'sameband'];
const site = { isHidden: () => false, isAdult: () => false, sourceOrder: () => order };

test('the favourite own player is searched first only while nothing was chosen', () => {
  assert.deepEqual([...harness({}, with_(null, 'AniLibria', { site }))._backendSourcePriority()],
    ['anilibria', 'yummy_anime', 'oldyummy', 'sameband']);
  assert.deepEqual([...harness({}, with_('anidub', 'AniLibria', { site }))._backendSourcePriority()], order);
  assert.deepEqual([...harness({}, with_(null, 'SHIZA Project', { site }))._backendSourcePriority()], order);
  const tab = harness({}, with_(null, 'AniLibria', { site }));
  tab._sessionDubKey = 'shiza project';
  assert.deepEqual([...tab._backendSourcePriority()], order);
  const off = order.filter(s => s !== 'sameband');  // свой источник выключен в панели: его нет в порядке
  const siteOff = { ...site, sourceOrder: () => off };
  assert.deepEqual([...harness({}, with_(null, 'Studio Band', { site: siteOff }))._backendSourcePriority()], off);
});

async function discovery(favorite, found) {
  const state = { backendSources: order };
  const p = harness({}, with_(null, favorite, { site, state, setTimeout, clearTimeout }));
  const calls = [];
  p._renderFoundSource = () => true;
  p.discoverBackend = async src => {
    calls.push(src);
    if (found.includes(src)) p.sources[`backend:${src}`] = { episodes: [{ num: 1 }] };
  };
  await p.discoverWithFallback();
  return { calls, active: p._activeSource };
}

// Серия 1 тайтла, где активен источник own: его озвучка даёт ownVideos (список или функция-обещание); запасной путь —
// озвучки yummy с кадрами Kodik, или ошибка, если fallbackFails. Ожидание кадров в 4 с здесь истекает сразу
async function ownSourceEpisode(favorite, own, ownVideos, { fallbackFails = false, secondVideos = null } = {}) {
  const kodik = [{ type: 'iframe', url: 'https://kodikplayer.com/serial/1/abc/720p' }];
  const api = { backendVideos: async key => (key === 'own2' ? secondVideos : key !== 'own1' ? kodik
    : typeof ownVideos === 'function' ? ownVideos() : ownVideos) };
  const quickTimer = (fn, ms) => setTimeout(fn, ms >= 4000 ? 0 : ms);
  const p = harness(api, with_(null, favorite, { site, setTimeout: quickTimer }));
  const played = [];
  let fallbacks = 0;
  Object.assign(p, {
    _activeSource: own, episodes: [{ num: 1, key: 'e1', _src: own }],
    closeEpisodeUnwatchConfirm() {}, _armFallback() {}, _rememberTabEpisode() {}, _chatEpisode() {},
    status() {}, renderDubs() {},
    _loadEpisodeDubs: async () => [{ label: own === 'anilibria' ? 'Aniliberty' : 'sameband.studio', _sourceKey: 'own1', _src: own },
      ...(secondVideos ? [{ label: 'Aniliberty Second', _sourceKey: 'own2', _src: own }] : [])],
    _tryAlternativeSourceForEpisode: async () => {
      fallbacks += 1;
      if (fallbackFails) throw new Error('other sources are down');
      p._activeSource = 'yummy_anime';
      return { ep: { num: 1 }, dubs: [{ label: 'Озвучка SHIZA Project', _sourceKey: 'y1', _src: 'yummy_anime' },
        { label: 'Озвучка AniLibria', _sourceKey: 'y2', _src: 'yummy_anime' }] };
    },
    playDub: async i => { played.push([p.currentDubs[i].label, p.currentDubs[i].iframeUrl || '']); },
  });
  await Object.getPrototypeOf(p).playEpisode.call(p, 0);  // настоящий playEpisode: harness заглушил его у экземпляра
  return { played, fallbacks, active: p._activeSource };
}
const m3u8 = [{ type: 'm3u8', url: 'https://cache.libria.fun/videos/1/1080/index.m3u8' }];
const kodikFrame = 'https://kodikplayer.com/serial/1/abc/720p';

test('the own player of the favourite that gives no frame yields to the same episode at the usual sources', async () => {
  assert.deepEqual(await ownSourceEpisode('AniLibria', 'anilibria', m3u8),
    { played: [['Озвучка AniLibria', kodikFrame]], fallbacks: 1, active: 'yummy_anime' });
  // У yummy нет «Studio Band» по имени — играет первая озвучка, а не сырой отказ кадра или «Нет видео»
  assert.deepEqual(await ownSourceEpisode('Studio Band', 'sameband', m3u8),
    { played: [['Озвучка SHIZA Project', kodikFrame]], fallbacks: 1, active: 'yummy_anime' });
});

test('an own player that gives a frame keeps playing; a source that is not the favourite own one is left as is', async () => {
  const ownFrame = [{ type: 'iframe', url: 'https://kodikplayer.com/serial/9/own/720p' }];
  assert.deepEqual(await ownSourceEpisode('AniLibria', 'anilibria', ownFrame),
    { played: [['Aniliberty', ownFrame[0].url]], fallbacks: 0, active: 'anilibria' });
  assert.deepEqual(await ownSourceEpisode('SHIZA Project', 'anilibria', m3u8),
    { played: [['Aniliberty', '']], fallbacks: 0, active: 'anilibria' });
});

test('no answer from the own player is no verdict: a timeout or a stale key keeps it', async () => {
  const stale = () => Promise.reject(Object.assign(new Error('gone'), { status: 410 }));
  for (const ownVideos of [() => new Promise(() => {}), stale]) {
    assert.deepEqual(await ownSourceEpisode('AniLibria', 'anilibria', ownVideos),
      { played: [['Aniliberty', '']], fallbacks: 0, active: 'anilibria' });
  }
});

test('one own dub with a frame is enough to stay on the own player', async () => {
  const frame = [{ type: 'iframe', url: 'https://kodikplayer.com/serial/9/own/720p' }];
  const result = await ownSourceEpisode('AniLibria', 'anilibria', m3u8, { secondVideos: frame });
  assert.deepEqual([result.fallbacks, result.active], [0, 'anilibria']);
});

test('when the usual sources fail the own dubs stay instead of an error', async () => {
  assert.deepEqual(await ownSourceEpisode('AniLibria', 'anilibria', m3u8, { fallbackFails: true }),
    { played: [['Aniliberty', '']], fallbacks: 1, active: 'anilibria' });
});

test('the own player goes alone before the others, and the search goes on without the title there', async () => {
  assert.deepEqual(await discovery('AniLibria', ['anilibria', 'yummy_anime']), { calls: ['anilibria'], active: 'anilibria' });
  assert.deepEqual(await discovery('AniLibria', ['yummy_anime']), { calls: ['anilibria', 'yummy_anime', 'oldyummy'], active: 'yummy_anime' });
  assert.deepEqual(await discovery('', ['yummy_anime']), { calls: ['yummy_anime', 'oldyummy'], active: 'yummy_anime' });
});
