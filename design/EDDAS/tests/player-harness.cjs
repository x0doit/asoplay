/*
 * Общее для проверок плеера (js/player/): класс Player в песочнице vm с подменённым окружением.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 */
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
// Модули плеера по порядку: settings и части раньше ядра — player.js ставит методы частей на прототип Player
const PLAYER_MODULES = ['settings', 'titles', 'dubs', 'dub-menu', 'sources', 'discovery', 'progress', 'episode-rows',
  'episodes', 'frame-messages', 'context-menu', 'controls', 'autonext', 'gates', 'playback', 'remote', 'frame',
  'fallback', 'midway', 'next-play', 'kodik-marks', 'kodik-skips', 'skip-chain', 'skip-times', 'skip-fix', 'skip',
  'silence', 'status-watch', 'kinds', 'player'];

// Шапка модуля — от начала файла до первой строки, что не import, не комментарий и не пустая: imports у нас всегда
// сверху. Import кончается строкой модуля (и «;», если есть), а не первой «;» — import без неё не проглотит код дальше
const SKIP = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/y;
const IMPORT_BARE = /import\s*(["'])[^"']*\1[ \t]*;?[ \t]*\r?\n?/y;
const IMPORT_FROM = /import\b[\s\S]*?\bfrom\s*(["'])[^"']*\1[ \t]*;?[ \t]*\r?\n?/y;
const MODULE_STRING = /\bfrom\s*(["'])[^"']*\1|^import\s*(["'])[^"']*\2/g;

/** Модуль без объявлений import в шапке. Сколько снято import — столько строк модуля в снятом, иначе ошибка: одно
 *  выражение не должно проглотить два объявления. */
function stripImports(text, name) {
  let pos = 0, head = '', imports = 0, strings = 0;
  for (;;) {
    SKIP.lastIndex = pos;
    let m = SKIP.exec(text);
    if (m && m[0].length) { head += m[0]; pos += m[0].length; continue; }
    if (!/^import\b/.test(text.slice(pos, pos + 7))) break;
    IMPORT_BARE.lastIndex = pos;
    m = IMPORT_BARE.exec(text);
    if (!m) { IMPORT_FROM.lastIndex = pos; m = IMPORT_FROM.exec(text); }
    if (!m) throw new Error(`js/player/${name}.js: an import without a module string`);
    imports += 1;
    strings += (m[0].match(MODULE_STRING) || []).length;
    pos += m[0].length;
  }
  if (strings !== imports) throw new Error(`js/player/${name}.js: ${imports} imports stripped, ${strings} module strings in them`);
  return head + text.slice(pos);
}

/** Код плеера для песочницы vm: модули js/player/ одной склейкой, у каждого сняты import в шапке и слово export перед
 *  function, async function, const, let и class. Файла нет или он пуст, после снятия осталась строка с import или
 *  export в начале, нет class Player — ошибка: иначе проверки плеера прошли бы мимо него. */
function playerModules() {
  const code = PLAYER_MODULES.map(name => {
    const text = readFileSync(join(__dirname, '..', 'js', 'player', `${name}.js`), 'utf8');
    if (!text.trim()) throw new Error(`js/player/${name}.js is empty`);
    return stripImports(text, name).replace(/^export (?=(?:async )?(?:function|const|let|class)\b)/gm, '');
  }).join('\n');
  if (/^(?:import|export)\b/m.test(code)) throw new Error('js/player: an import or export is left after stripping');
  if (!/^class Player \{$/m.test(code)) throw new Error('js/player: no class Player');
  return code;
}
const playerSource = playerModules();
let lastContext = null;

/** Модуль страницы без своих import (js/*.js) — объектом его export, как `import * as` в app.js; globals — что из
 *  окружения браузера ему нужно (в песочнице vm, например, нет URL). */
function browserModule(rel, globals = {}) {
  const code = readFileSync(join(__dirname, '..', rel), 'utf8');
  const names = [...code.matchAll(/^export (?:async )?(?:function|const|let|class) (\w+)/gm)].map(m => m[1]);
  const context = vm.createContext({ ...globals });
  vm.runInContext(`${code.replace(/^export /gm, '')}\nglobalThis.__module = { ${names.join(', ')} };`, context);
  return context.__module;
}

function harness(api = {}, globals = {}) {
  const nodes = new Map();
  const context = vm.createContext({ api, console: { warn() {} }, Set, Map, esc: s => s,
    state: { backendSources: ['oldyummy', 'yummy_anime'] },
    // Вид плеера по адресу кадра (js/shared/player-kinds.js) — настоящий модуль с настоящим URL
    playerKindOf: browserModule('js/shared/player-kinds.js', { URL }).playerKindOf,
    ruEpisodeTitle: (name, num) => name || `Episode ${num}`,
    titleSimilarity: () => 1,
    $: selector => {
      if (!nodes.has(selector)) {
        nodes.set(selector, { classList: { toggle() {} }, querySelector: () => null, appendChild() {},
          style: { setProperty() {} } });
      }
      return nodes.get(selector);
    },
    $$: () => [],
    // Чат серии (js/chat/episode-chat.js) создаётся при показе серии — в песочнице он пустой
    EpisodeChat: class { setSeek() {} setEpisode() {} show() {} time() {} setPlaying() {} destroy() {} },
    // «Продолжить с» (js/player/resume.js) рисует кнопку в шапке — в песочнице её нет
    ResumeButton: class { set() {} setCan() {} episode() {} time() {} destroy() {} },
    resumePoint: () => null,
    // Время m:ss для плашек перехода посреди серии (js/player/midway.js) — настоящее, из того же модуля
    clock: browserModule('js/player/resume.js').clock,
    // Имена озвучек (js/shared/dub-names.js) — настоящий модуль; выбора на тайтле и любимой нет, пока проверка не
    // задаст
    dubNames: browserModule('js/shared/dub-names.js'),
    prefs: { getDub: () => null, getFavoriteDub: () => '' },
    account: {}, realtime: { watchComments() {} }, SheetDrag: {}, BACKEND: '',
    // Полный и свой экран (js/shared/screen.js): в песочнице ничего не раскрыто и раскрывать нечего
    screenElement: () => null, ownScreen: () => null, ownScreenOnly: () => false, onScreenChange: () => () => {},
    enterOwnScreen() {}, exitOwnScreen() {},
    // Сборка библиотеки AsoPlayer (js/player/library.js) в песочнице не грузится: кадр библиотеки играет сам, клавиш
    // страницы и кнопок поверх видео нет (кнопки — подставкой skipsDouble, где проверка их ждёт)
    asoPlayer: () => Promise.resolve(null), libraryKeys: () => () => {},
    librarySkips: () => ({ set() {}, destroy() {} }),
    // Края своего поиска (js/player/skip-times.js, /src/skip): сети в песочнице нет — запрос не удаётся, и кнопки
    // идут по разметке Kodik, как при выключенном поиске
    fetchJson: () => Promise.reject(new Error('no network in the sandbox')), URLSearchParams,
    document: { addEventListener() {}, removeEventListener() {},
      // «Неточно?» (js/player/skip-fix.js) плеер создаёт в слое кнопок
      createElement: () => ({ classList: { toggle() {} } }) },
    ...globals,
    // Решения панели (js/shared/site.js): чего проверка не задала — по умолчанию (видов плеера выключенных нет)
    site: { isHidden: () => false, isAdult: () => false, sourceOrder: () => [], players: () => ({}), ...globals.site },
  });
  vm.runInContext(playerSource + '\nglobalThis.Player = Player;\nglobalThis.playerVolume = playerVolume;', context);
  // На прототипе — constructor и 136 методов: часть, которую ядро не поставило, здесь видна сразу
  const names = Object.getOwnPropertyNames(context.Player.prototype).length;
  if (names !== 137) throw new Error(`js/player: ${names} names on the Player prototype, expected 137`);
  lastContext = context;
  const p = Object.create(context.Player.prototype);
  Object.assign(p, { sources: {}, episodes: [], currentEp: 0, _reqId: 1,
    _dubsCache: new Map(), malId: 38000, anime: { year: 2019 }, titles: ['Demon Slayer'],
    _bindPlayerControls() {}, _setupAutoNext() {}, _fetchEpisodeProgress: async () => {},
    renderEpisodes() {}, playEpisode() {}, _resumeIndex: () => 0, _syncCurrentEpisodeTitle() {},
    // Пересоздание кадра (js/player/frame-reload.js) ставит конструктор, его здесь нет — и просьб кадра нет, и
    // забывать нечего
    _frameReload: { message: () => false, ready() {}, forget() {} },
  });
  return p;
}

/** Песочница последнего вызова harness: в ней playerVolume и остальное окружение плеера. */
const last = () => lastContext;

/** Подставка AsoPlayer.skips (librarySkips, js/player/library.js) по договору библиотеки: кнопка отрезка видна на
 *  [from, to) и перематывает на его конец, «Следующая серия» — с секунды at, пока позиция и длина серии известны, и
 *  зовёт onNext. Кнопки — узлы слоя box по классам виджета: .ap-skip-part (kind — вид видимого отрезка) и
 *  .ap-skip-next; по ним же js/player/skip.js ставит «Неточно?». Удержание нажатой кнопки и место — дело библиотеки,
 *  здесь их нет. */
function skipsDouble(box, source, options) {
  const part = box.querySelector('.ap-skip-part'), next = box.querySelector('.ap-skip-next');
  let data = { segments: [], next: null };
  const draw = () => {
    const t = source.time, shown = data.segments.find(s => t >= s.from && t < s.to) || null;
    const on = !!data.next && source.duration > 0 && t > 0 && t >= data.next.at;
    Object.assign(part, { hidden: !shown, kind: shown?.kind, onclick: () => shown && source.seek(shown.to) });
    Object.assign(next, { hidden: !on, onclick: () => on && options.onNext() });
  };
  source.on('timeupdate', draw);
  return { set(given) { data = given; draw(); }, destroy() {} };
}

/** Сообщение нашего кадра iframe в проверке — через живую связь с кадром библиотеки (js/player/remote.js): «кадр
 *  готов» и просьбы пересоздать страница берёт только так. Связь — у нынешнего окна плеера и его адреса (новый адрес —
 *  новая связь, как после hello); старое окно не связывается: его связь страница сняла */
function viaLink(p, iframe) {
  const now = p._remote;
  if (!iframe || p._iframeEl !== iframe || (now?.iframe === iframe && now.src === iframe.src)) return;
  p._remote = { iframe, src: iframe.src, live: true, shim: iframe.contentWindow, link: { panel: null, destroy() {} } };
}

module.exports = { browserModule, harness, last, playerModules, skipsDouble, viaLink };
