/*
 * Каркас страницы тайтла (js/app/anime-shell.js, anime-shell-html.js) и разметка сервера (core/modules/title_markup.py)
 * — одно и то же: теги, атрибуты и текст после сжатия пробелов. Данные — общая фикстура core/tests/fixtures/
 * title_skeleton: ответ /full, запись кеша страниц (по ней рисует сервер) и разметка сервера (её же сверяет
 * core/tests/test_page_markup.py). Страница рисует каркас из ответа каталога, а без него (робот: /proxy/jikan закрыт) —
 * из данных сервера в странице (_animeFromSSR, js/app/anime-view.js). Не сверяются: стиль (размер названия, место
 * кнопок вошедшего), метка разметки сервера (data-ssr), содержимое полосы сезонов, оценки и «Похожего» (сервер их
 * заполняет сразу, страница — потом) и меню страницы (выбор списка, озвучка).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..). Настоящие: anime-shell.js,
 * anime-shell-html.js, text.js, shared/images.js, из base.js — SHIKI_ORIGIN, esc и loadingBlock, из trailer.js —
 * getTrailerId; остальное — заглушки ниже.
 *   node --test design/EDDAS/tests/title-skeleton.test.cjs
 */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const js = (...parts) => readFileSync(join(__dirname, '..', 'js', ...parts), 'utf8');
const fixture = name => readFileSync(join(__dirname, '..', '..', '..', 'core', 'tests', 'fixtures', 'title_skeleton',
  name), 'utf8');
const asUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const pick = (source, re) => {
  const found = re.exec(source);
  assert.ok(found, `no ${re}`);
  return found[0];
};
const IMG_HOSTS = ['cdn.myanimelist.net'];  // как site_settings.img_hosts в test_page_markup.py
const SOCIAL = { site_url: 'https://animesocial.online', site_name: 'AnimeSocial' };  // как animesocial.public_view

const base = js('app', 'base.js');
const BASE = [
  `import * as images from "${asUrl(js('shared', 'images.js'))}";`,
  pick(base, /^export const SHIKI_ORIGIN = .*;$/m),
  pick(base, /^export const esc = .*;$/m),
  pick(base, /^export function loadingBlock\([^)]*\) \{\n[^\n]*\n\}$/m),
  `images.configure({ backend: "", available: true, imgHosts: ${JSON.stringify(IMG_HOSTS)} });`,
  'export const imgUrl = u => images.url(u);',
  'export const $ = s => (s === "#outlet" ? globalThis.outlet : null);',
].join('\n');
const rewrite = (name, imports) => js('app', name).replace(/ from "(\.{1,2}\/[a-z/-]+\.js)";/g, (line, path) => {
  assert.ok(path in imports, `${name} imports ${path}: no stand-in here`);
  return ` from "${asUrl(imports[path])}";`;
});
const SHELL = {
  '../account.js': 'export const store = { getListEntry: () => null }; export const openRepost = () => {};',
  './trailer.js': `${pick(js('app', 'trailer.js'), /^export function getTrailerId[\s\S]*?\n\}$/m)}
export const bindTrailer = () => () => {};`,
  './base.js': BASE,
  './text.js': js('app', 'text.js'),
  './state.js': `export const state = { social: ${JSON.stringify(SOCIAL)} };
export const favs = { has: () => false }; export const lightbox = { open() {} };`,
  './anime-shell-html.js': rewrite('anime-shell-html.js', {
    '../shared/site.js': 'export const isAdult = () => false; export const isHidden = () => false;',
    './base.js': BASE,
  }),
  './anime-extras.js': 'export const renderRatingStars = () => {}; export const renderSeasonsBar = () => {};',
};
const shell = import(asUrl(rewrite('anime-shell.js', SHELL)));
const text = import(asUrl(js('app', 'text.js')));
const fromSSR = new Function(`${pick(js('app', 'anime-view.js'), /^function _animeFromSSR\(d\) \{[\s\S]*?\n\}$/m)}
return _animeFromSSR;`)();
globalThis.window = globalThis.document = { addEventListener() {}, removeEventListener() {} };

/** Каркас страницы: входы renderAnimeShell — как у viewAnime (постер, названия, описание), a — данные тайтла */
async function pageShell(a, ssr) {
  const { renderAnimeShell } = await shell;
  const { hasCyrillic } = await text;
  const poster = a.images?.jpg?.large_image_url || a.images?.jpg?.image_url || '';
  const titleEn = a.title_english || a.title;
  const titleRu = ssr?.title_ru || '';
  const synopsis = hasCyrillic(ssr?.synopsis) ? ssr.synopsis.trim()
    : (a.synopsis || '').replace(/\[.*?\]/g, '').trim();
  globalThis.outlet = { innerHTML: '', querySelectorAll: () => [], querySelector: () => null };
  renderAnimeShell({ a, banner: poster, poster, titleMain: titleRu || titleEn, titleOrig: titleRu ? titleEn : '',
    synopsis });
  return globalThis.outlet.innerHTML;
}

const VOID = new Set(['img', 'input', 'br']);
const FILLED = new Set(['avSeasonsBar', 'avRate', 'avRecs']);  // сервер заполняет сразу, страница — потом
const PAGE_ONLY = new Set(['avListPickerPop', 'avDubPop']);  // меню страницы
const IGNORED = new Set(['style', 'data-ssr']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'" };
const decode = s => s.replace(/&(amp|lt|gt|quot|#39|#x27);/g, (m, name) => ENTITIES[name]);

/** Дерево разметки: узел — тег, атрибуты (значения раскрыты) и дети; текст — со сжатыми пробелами, пустой не входит */
function tree(html) {
  const root = { children: [] };
  const stack = [root];
  for (const [, close, tag, attrs, chunk] of html.matchAll(
    /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z][a-z0-9-]*(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi)) {
    const top = stack[stack.length - 1];
    if (chunk !== undefined) {
      const words = decode(chunk).replace(/\s+/g, ' ').trim();
      if (words) top.children.push(words);
    } else if (close) {
      assert.equal(stack.pop().tag, tag, `</${tag}> closes another tag`);
    } else {
      const node = { tag, attrs: {}, children: [] };
      for (const [, name, value] of attrs.matchAll(/([a-z][a-z0-9-]*)(?:="([^"]*)")?/gi)) {
        node.attrs[name] = decode(value ?? '');
      }
      top.children.push(node);
      if (!VOID.has(tag)) stack.push(node);
    }
  }
  assert.equal(stack.length, 1, 'unclosed tags');
  return root;
}

/** Строки сверки по порядку: открывающий тег с атрибутами по имени (классы — через один пробел), текст, закрывающий */
function flat(node, out = []) {
  for (const child of node.children) {
    if (typeof child === 'string') {
      out.push(child);
    } else if (FILLED.has(child.attrs.id)) {
      out.push(`<${child.tag} id="${child.attrs.id}">`, `</${child.tag}>`);
    } else if (!PAGE_ONLY.has(child.attrs.id)) {
      const attrs = Object.entries(child.attrs).filter(([name]) => !IGNORED.has(name) && name !== 'data-text').map(([name, value]) =>
        `${name}="${name === 'class' ? value.split(/\s+/).filter(Boolean).join(' ') : value}"`).sort();
      out.push(`<${[child.tag, ...attrs].join(' ')}>`);
      flat(child, out);
      if (child.attrs['data-text']) out.push(child.attrs['data-text']);  // подпись, которую сервер отдаёт стилю
      out.push(`</${child.tag}>`);
    }
  }
  return out;
}

const full = JSON.parse(fixture('full.json'));
const record = JSON.parse(fixture('record.json'));
const server = flat(tree(fixture('server.html')));

test('the server markup is the skeleton of this title', () => {
  for (const line of ['Тетрадь смерти', '<section aria-label="Плеер" class="ed-panel sp-player" id="avPlayerCard">',
    '<dd>', 'R - 17+ (violence & profanity)', '<div id="avRecs">', '<nav id="avSeasonsBar">']) {
    assert.ok(server.includes(line), line);
  }
});

test('the page draws the same skeleton from the catalog answer and shows what the server hides', async () => {
  const page = await pageShell(full.data, record);
  assert.deepEqual(flat(tree(page)), server);
  // Выбор списка и «В избранное» зависят от входа: сервер держит их место скрытым, страница показывает
  for (const id of ['avListPicker', 'avFavBtn']) {
    assert.match(fixture('server.html'), new RegExp(`id="${id}"[^>]* style="visibility:hidden"`), id);
    assert.doesNotMatch(page, new RegExp(`id="${id}"[^>]* style=`), id);
  }
});

test('without the catalog (a robot) the page draws the same skeleton from the server data in the page', async () => {
  assert.deepEqual(flat(tree(await pageShell(fromSSR(record), record))), server);
});
