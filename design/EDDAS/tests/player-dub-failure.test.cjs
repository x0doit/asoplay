/*
 * Сбой включения озвучки (П11): озвучки серии не перезагрузились после просроченного ключа — плашка «Не удалось
 * загрузить «…»» с «Повторить», а не вечное «Загружаем…»; отказ playDub при выборе в окне озвучек — та же плашка;
 * устаревший запрос (сменили серию) и ушедшая со страницы — молча. Перезагрузились — та же озвучка по точной подписи,
 * а не её пара с тем же _dubKey («Дубляж X» при «Озвучка X»).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness, last } = require('./player-harness.cjs');

const NOTICE = 'Не удалось загрузить «Озвучка AniLibria». Попробуйте ещё раз.';

/** Плеер с одной озвучкой без адреса кадра; видео озвучки отвечают «ключ просрочен» (410). */
function dubPlayer() {
  const p = harness({ backendVideos: async () => { throw Object.assign(new Error('410'), { status: 410 }); } });
  const statuses = [];
  Object.assign(p, {
    currentDubs: [{ label: 'Озвучка AniLibria', _sourceKey: 'k1', _src: 'anilibria' }],
    episodes: [{ num: 1, key: 'e1' }],
    renderDubs() {},
    status: (message, options = {}) => statuses.push([message, options]),
    _reloadCurrentEpisodeDubs: async () => { throw new Error('network down'); },
  });
  return { p, statuses };
}

test('after a stale key the same dub plays again by its exact label, not the «Дубляж» one', async () => {
  const { p } = dubPlayer();
  const fresh = [{ label: 'Дубляж AniLibria', _sourceKey: 'f1', _src: 'anilibria' },
    { label: 'Озвучка AniLibria', _sourceKey: 'f2', _src: 'anilibria' }];
  p._reloadCurrentEpisodeDubs = async () => { p.currentDubs = fresh; return fresh; };
  const playDub = p.playDub.bind(p), played = [];
  p.playDub = async (i, options) => {  // первый вызов — настоящий, второй (после перезагрузки) — только запись
    played.push([i, options?.retryStale]);
    return played.length === 1 && playDub(i, options);
  };
  await p.playDub(0);
  assert.deepEqual(played, [[0, undefined], [1, false]]);
  assert.equal(p.currentDubIdx, 1);
});

test('a failed reload of the episode dubs after a stale key ends in a retry notice, not «Загружаем…»', async () => {
  const { p, statuses } = dubPlayer();
  await p.playDub(0);
  assert.equal(statuses[0][0], 'Загружаем «Озвучка AniLibria»…');
  const [message, options] = statuses.at(-1);
  assert.equal(message, NOTICE);
  assert.equal(typeof options.retry, 'function');
});

test('the same reload failure of a stale request stays silent: the new episode owns the status', async () => {
  const { p, statuses } = dubPlayer();
  p._reloadCurrentEpisodeDubs = async () => { p._reqId += 1; throw new Error('network down'); };
  await p.playDub(0);
  assert.deepEqual(statuses.map(([m]) => m), ['Загружаем «Озвучка AniLibria»…']);
});

test('a rejected playDub from the dub menu shows the same notice, and nothing once the page is gone', async () => {
  const { p, statuses } = dubPlayer();
  p.playDub = async () => { throw new Error('boom'); };
  await last().playDubOrNotice(p, 0);
  assert.equal(statuses.at(-1)[0], NOTICE);
  const shown = statuses.length;
  p.destroyed = true;
  await last().playDubOrNotice(p, 0);
  assert.equal(statuses.length, shown);
});

test('a click on a dub in the menu goes through the same catch: the notice, not an unhandled rejection', async () => {
  // Окно озвучек без настоящего DOM: элементы помнят детей и слушатели клика
  const element = () => ({ children: [], listeners: {}, style: {}, setAttribute() {},
    appendChild(child) { this.children.push(child); }, addEventListener(type, fn) { this.listeners[type] = fn; } });
  const nodes = { '#avDubTabs': element(), '#avDubTrigger': element(), '.sp-dub-label': element() };
  const p = harness({}, { $: selector => nodes[selector] || null,
    document: { createElement: element, addEventListener() {}, removeEventListener() {} },
    prefs: { getDub: () => null, getFavoriteDub: () => '', setDub() {} } });
  const statuses = [];
  Object.assign(p, {
    currentDubs: [{ label: 'Озвучка AniLibria', _sourceKey: 'k1', _src: 'anilibria' }], currentDubIdx: 0,
    status: (message, options = {}) => statuses.push([message, options]), closeDubPop() {},
    playDub: async () => { throw new Error('boom'); },
  });
  p.renderDubs();
  const button = nodes['#avDubTabs'].children[0].children[0].children[0];
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(statuses.at(-1)?.[0], NOTICE);
});

test('the retry of the notice plays the same dub again through the same catch', async () => {
  const { p, statuses } = dubPlayer();
  const played = [];
  p.playDub = async i => { played.push(i); throw new Error('boom'); };
  await last().playDubOrNotice(p, 0);
  await statuses.at(-1)[1].retry();
  assert.deepEqual(played, [0, 0]);
  assert.equal(statuses.filter(([m]) => m === NOTICE).length, 2);
});
