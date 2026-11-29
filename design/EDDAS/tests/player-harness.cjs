/*
 * Общее для проверок плеера из app.js: класс Player в песочнице vm с подменённым окружением.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * До шага 6 фронтенд лежит в корне проекта (app.js, js/), поэтому пути идут от корня.
 */
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, '..', 'js', 'app.js'), 'utf8');
const playerStart = source.indexOf('// ---------- player ----------');
const playerEnd = source.indexOf('// ---------- router ----------');
// Метки не нашлись или стоят не по порядку — срез пустой или чужой, и проверки плеера прошли бы мимо Player
if (playerStart < 0 || playerEnd < playerStart || !source.slice(playerStart, playerEnd).includes('class Player {')) {
  throw new Error('app.js: no class Player between the player and router markers');
}
const playerSource = source.slice(playerStart, playerEnd);
let lastContext = null;

/** Модуль страницы без своих import (js/*.js) — объектом его export, как `import * as` в app.js. */
function browserModule(rel) {
  const code = readFileSync(join(__dirname, '..', rel), 'utf8');
  const names = [...code.matchAll(/^export (?:async )?(?:function|const|let|class) (\w+)/gm)].map(m => m[1]);
  const context = vm.createContext({});
  vm.runInContext(`${code.replace(/^export /gm, '')}\nglobalThis.__module = { ${names.join(', ')} };`, context);
  return context.__module;
}

function harness(api = {}, globals = {}) {
  const nodes = new Map();
  const context = vm.createContext({ api, console: { warn() {} }, Set, Map, esc: s => s,
    state: { backendSources: ['oldyummy', 'yummy_anime'] },
    site: { isHidden: () => false, isAdult: () => false, sourceOrder: () => [] },
    ruEpisodeTitle: (name, num) => name || `Episode ${num}`,
    titleSimilarity: () => 1,
    $: selector => {
      if (!nodes.has(selector)) nodes.set(selector, { classList: { toggle() {} }, querySelector: () => null });
      return nodes.get(selector);
    },
    $$: () => [],
    // Чат серии (js/chat/episode-chat.js) создаётся при показе серии — в песочнице он пустой
    EpisodeChat: class { setSeek() {} setEpisode() {} show() {} time() {} destroy() {} },
    // Клавиши плеера (js/player/keys.js) слушают страницу — в песочнице слушать нечего
    bindPlayerKeys: () => () => {},
    // «Продолжить с» (js/player/resume.js) рисует кнопку в шапке — в песочнице её нет
    ResumeButton: class { set() {} setCan() {} episode() {} time() {} destroy() {} },
    resumePoint: () => null,
    // Имена озвучек (js/shared/dub-names.js) — настоящий модуль; выбора на тайтле и любимой нет, пока проверка не
    // задаст
    dubNames: browserModule('js/shared/dub-names.js'),
    prefs: { getDub: () => null, getFavoriteDub: () => '' },
    account: {}, realtime: {}, SheetDrag: {}, BACKEND: '',
    document: { addEventListener() {}, removeEventListener() {} },
    ...globals,
  });
  vm.runInContext(playerSource + '\nglobalThis.Player = Player;\nglobalThis.playerVolume = playerVolume;', context);
  lastContext = context;
  const p = Object.create(context.Player.prototype);
  Object.assign(p, { sources: {}, episodes: [], currentEp: 0, _reqId: 1,
    _dubsCache: new Map(), malId: 38000, anime: { year: 2019 }, titles: ['Demon Slayer'],
    _bindPlayerControls() {}, _setupAutoNext() {}, _fetchEpisodeProgress: async () => {},
    renderEpisodes() {}, playEpisode() {}, _resumeIndex: () => 0, _syncCurrentEpisodeTitle() {},
    // Пересоздание кадра (js/player/frame-reload.js) ставит конструктор, его здесь нет — и просьб кадра нет
    _frameReload: { message: () => false, ready() {} },
  });
  return p;
}

/** Песочница последнего вызова harness: в ней playerVolume и остальное окружение плеера. */
const last = () => lastContext;

module.exports = { browserModule, harness, last };
