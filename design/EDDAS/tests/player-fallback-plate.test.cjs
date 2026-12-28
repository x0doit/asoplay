/*
 * Плашка «Переключили на «…»» после перехода к другому плееру (js/player/fallback.js): только когда документ нового
 * кадра загрузился (load), и после паузы — кадр ошибки за неё скажет, что не играет (в WebKit его сообщение приходит
 * после load), тогда плашки нет; другая серия, уход со страницы или другой кадр до load — плашки нет; одна на
 * переход; имя — короткое, как на кнопке озвучки и в окне озвучек; 3 с, у плашки снимка кадра — свои 1,8 с.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness } = require('./player-harness.cjs');
const { player, frameError } = require('./player-fallback-stub.cjs');

test('the plate waits for the new frame to load and a pause after it, names the dub as its button does, 3 s', async () => {
  const { p, log, load, pause } = player(['Озвучка A', 'Озвучка РуАниме / DEEP']);
  await frameError(p);
  load();
  assert.deepEqual(log.notices, [], 'none while the old frame is in the window, none at load itself');
  await pause();
  assert.deepEqual([log.notices, log.ms], [['Переключили на «РуАниме / DEEP»'], [3000]]);
  load();
  await pause();
  assert.equal(log.notices.length, 1, 'the frame loading again (a page inside it) is no second switch');
});

test('a frame that says it does not play during the pause gets no plate: WebKit sends load first', async () => {
  const { p, log, load, pause } = player(['Озвучка A', 'Озвучка B']);
  await frameError(p);
  load();
  await frameError(p);  // кадр «Озвучки B»: сообщение после load, пока пауза не прошла
  await pause();
  assert.deepEqual([log.played, log.notices, log.unavailable], [['Озвучка B'], [], 1]);
});

test('no plate when the episode changed, the page was left or another frame came before the load', async () => {
  const changes = [p => { p._reqId += 1; }, p => { p.destroyed = true; }, p => { p._iframeEl.src = '/player/frame?url=x'; }];
  for (const change of changes) {
    const { p, log, loaded } = player(['Озвучка A', 'Озвучка B']);
    await frameError(p);
    change(p);
    await loaded();
    assert.deepEqual(log.notices, []);
  }
});

test('the short name drops «Озвучка», «Субтитры», «Оригинал» in front; nothing left — the whole label', () => {
  const p = harness();
  const labels = ['Озвучка AniLibria', 'Субтитры Crunchyroll', 'Оригинал', 'РуАниме / DEEP'];
  assert.deepEqual(labels.map(label => p._shortDubLabel({ label })), ['AniLibria', 'Crunchyroll', 'Оригинал', 'РуАниме / DEEP']);
});

test('the dub button and its menu show the short name the plate gives', () => {
  const made = [], nodes = {};
  const el = () => { const e = { style: {}, setAttribute() {}, appendChild() {}, addEventListener() {} }; made.push(e); return e; };
  const p = harness({}, { $: sel => (nodes[sel] ||= el()), document: { createElement: el, addEventListener() {} } });
  Object.assign(p, { currentDubs: [{ label: 'Озвучка РуАниме / DEEP' }], currentDubIdx: 0 });
  p.renderDubs();
  assert.equal(nodes['.sp-dub-label'].textContent, 'РуАниме / DEEP');
  assert.ok(made.some(e => String(e.innerHTML).startsWith('<span class="sp-dub-name">РуАниме / DEEP</span>')));
});

test('the screenshot notice keeps its 1.8 s; the switch plate passes its own time', () => {
  const ms = [];
  const p = harness({}, { setTimeout: (fn, t) => ms.push(t), clearTimeout() {},
    $: () => ({ querySelector: () => null, appendChild() {} }),
    document: { createElement: () => ({ setAttribute() {}, classList: { toggle() {} } }), addEventListener() {} } });
  p._flashPlayerNotice('Скриншот сохранён');
  p._flashPlayerNotice('Переключили на «C»', false, 3000);
  assert.deepEqual(ms, [1800, 3000]);
});
