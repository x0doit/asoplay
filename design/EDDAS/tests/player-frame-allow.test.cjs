/*
 * Кадр плеера на странице: разрешения iframe (js/player/frame.js, hardenFrame). Документ плеера за прокси лежит в CSP-песочнице
 * без allow-same-origin (с 1db5224), его адрес непрозрачный: разрешение без списка пускает только адрес из src, и
 * внутри плеера пропадал полный экран. Поэтому у каждого разрешения — список «*».
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const source = readFileSync(join(__dirname, '../js/player/frame.js'), 'utf8');
// Срезы ниже — от const hardenFrame в createIframe: его нет в файле — проверки прошли бы по чужому или пустому тексту
const hardenAt = source.indexOf('const hardenFrame');
assert.ok(hardenAt >= 0 && source.includes('createIframe(url, opts) {'),
  'js/player/frame.js: createIframe with const hardenFrame');

test('the player iframe allows fullscreen and the rest to its opaque document, not only to the src origin', () => {
  const allow = source.match(/node\.allow = "([^"]+)"/)?.[1];
  assert.ok(allow, 'hardenFrame sets node.allow');
  const features = Object.fromEntries(allow.split(';').map(part => part.trim().split(/\s+/)).map(([name, ...list]) => [name, list]));
  for (const name of ['autoplay', 'fullscreen', 'picture-in-picture', 'encrypted-media']) {
    assert.deepEqual(features[name], ['*'], `${name} *`);
  }
});

test('hardenFrame still drops allowfullscreen and keeps the sandbox flags', () => {
  const body = source.slice(hardenAt, hardenAt + 900);
  assert.match(body, /removeAttribute\("allowfullscreen"\)/);
  assert.match(body, /setAttribute\("sandbox", `allow-scripts allow-presentation\$\{sameOrigin \? " allow-same-origin" : ""\}`\)/);
});
