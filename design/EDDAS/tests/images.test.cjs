/*
 * Картинки чужих хостов (js/shared/images.js): какой адрес идёт в src — через /proxy/img или напрямую, и запасной путь
 * — один повтор напрямую, когда картинка через прокси не загрузилась.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * До шага 6 фронтенд лежит в корне проекта (app.js, js/), поэтому пути идут от корня.
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const source = readFileSync(join(__dirname, '..', 'js', 'shared', 'images.js'), 'utf8');
let copies = 0;
// Свой экземпляр модуля на проверку: у модуля своё состояние (правила)
const fresh = () => import(`data:text/javascript;base64,${Buffer.from(`${source}\n// ${++copies}`).toString('base64')}`);

const MAL = 'https://cdn.myanimelist.net/images/anime/1/1.jpg';
const IMG_HOSTS = ['cdn.myanimelist.net', 'myanimelist.net', 's4.anilist.co', 'shikimori.one'];
const proxied = (u, backend = '') => `${backend}/proxy/img?url=${encodeURIComponent(u)}`;

function storage(saved = {}) {
  const data = new Map(Object.entries(saved));
  const store = { data, removeItem: key => data.delete(key), getItem: key => (data.has(key) ? data.get(key) : null) };
  Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true, writable: true });
  return store;
}

// Документ и картинка без браузера: обработчики ошибок на фазе перехвата и атрибут src.
function page() {
  const handlers = [];
  globalThis.HTMLImageElement = class {
    constructor(src) { this.attrs = { src }; this.dataset = {}; }
    getAttribute(name) { return this.attrs[name] ?? null; }
    setAttribute(name, value) { this.attrs[name] = String(value); }
  };
  const doc = {
    documentElement: { dataset: {} },
    addEventListener: (type, fn, capture) => { assert.equal(type, 'error'); assert.equal(capture, true); handlers.push(fn); },
  };
  const fail = (img) => {
    let stopped = false;
    handlers.forEach(fn => fn({ target: img, stopPropagation: () => { stopped = true; } }));
    return stopped;
  };
  return { doc, handlers, fail, img: src => new globalThis.HTMLImageElement(src) };
}

test('nothing is rewritten until the server is up and names its image hosts', async () => {
  const images = await fresh();
  assert.equal(images.url(MAL), MAL);
  images.configure({ backend: '', available: false, imgHosts: IMG_HOSTS });
  assert.equal(images.url(MAL), MAL);
  assert.equal(images.url(''), '');
  assert.equal(images.url(undefined), '');
});

test('every listed host goes through the proxy with the backend address, MAL included', async () => {
  const images = await fresh();
  images.configure({ backend: 'http://localhost:8787/', available: true, imgHosts: IMG_HOSTS });
  assert.equal(images.url(MAL), proxied(MAL, 'http://localhost:8787'));
  assert.equal(images.url('https://x.s4.anilist.co/a.png'), proxied('https://x.s4.anilist.co/a.png', 'http://localhost:8787'));
  for (const u of ['https://evil.test/a.jpg', 'https://s4.anilist.co.evil.test/a.jpg', 'https://evils4.anilist.co/a.jpg',
                   '/assets/eddas/img/empty.svg', 'data:image/png;base64,AAAA', 'blob:http://localhost/1']) {
    assert.equal(images.url(u), u, u);
  }
});

test('panel hosts in the list go through the proxy too, and a status frame without the list keeps it', async () => {
  const images = await fresh();
  images.configure({ backend: '', available: true, imgHosts: [...IMG_HOSTS, 'img.example.com'] });
  assert.equal(images.url('https://a.img.example.com/a.png'), proxied('https://a.img.example.com/a.png'));
  images.configure({ available: true });
  assert.equal(images.url(MAL), proxied(MAL));
  images.configure({ available: false });
  assert.equal(images.url(MAL), MAL);  // сервер пропал — напрямую
});

test('only addresses the proxy would accept are sent to it, the rest stay direct', async () => {
  const images = await fresh();
  images.configure({ backend: '', available: true, imgHosts: IMG_HOSTS });
  assert.equal(images.url('https://cdn.myanimelist.net:443/a.jpg'), proxied('https://cdn.myanimelist.net:443/a.jpg'));
  assert.equal(images.url('http://CDN.MyAnimeList.net./a.jpg'), proxied('http://CDN.MyAnimeList.net./a.jpg'));
  for (const u of ['https://cdn.myanimelist.net:8443/a.jpg', 'https://user:pw@cdn.myanimelist.net/a.jpg',
                   'https://@cdn.myanimelist.net/a.jpg', 'https://x%2ey.cdn.myanimelist.net/a.jpg',
                   'https://evil.test\\@cdn.myanimelist.net/a.jpg', 'https://cdn.myanimelist.net:+443/a.jpg']) {
    assert.equal(images.url(u), u, u);
  }
});

test('a picture that failed through the proxy is tried directly once, before its own onerror', async () => {
  storage();
  const images = await fresh();
  images.configure({ backend: 'http://localhost:8787', available: true, imgHosts: IMG_HOSTS });
  const { doc, fail, img } = page();
  images.install(doc);
  images.install(doc);  // второй раз — без второго обработчика
  const picture = img(images.url(MAL));
  assert.equal(fail(picture), true);
  assert.equal(picture.getAttribute('src'), MAL);
  assert.equal(fail(picture), false);  // напрямую тоже не вышло — дальше обработчики самой картинки
  assert.equal(picture.getAttribute('src'), MAL);
});

test('other failed pictures are left to their own handlers', async () => {
  storage();
  const images = await fresh();
  images.configure({ backend: '', available: true, imgHosts: IMG_HOSTS });
  const { doc, fail, img } = page();
  images.install(doc);
  for (const src of [MAL, '/assets/a.png', '/proxy/img?url=%E0%A4%A', proxied('https://evil.test/a.jpg').replace('evil', 'ev%il')]) {
    const picture = img(src);
    assert.equal(fail(picture), false, src);
    assert.equal(picture.getAttribute('src'), src);
  }
  assert.equal(fail({ getAttribute: () => proxied(MAL) }), false);  // не картинка
});

test('the old per-host memory is wiped once, and a missing localStorage does not break install', async () => {
  const store = storage({ av_img_proxy: '{"cdn.myanimelist.net": 1}', other: 'kept' });
  const images = await fresh();
  images.install(page().doc);
  assert.deepEqual([...store.data.keys()], ['other']);
  Object.defineProperty(globalThis, 'localStorage', { get() { throw new Error('storage is off'); }, configurable: true });
  const again = await fresh();
  assert.doesNotThrow(() => again.install(page().doc));
});
