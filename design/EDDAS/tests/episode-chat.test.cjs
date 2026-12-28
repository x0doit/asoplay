/*
 * Чат серии, чистая логика (js/chat/logic.js): минута серии, слова и даты, порядок и окна списка, пауза после
 * отказа. Полоски — в episode-chat-strips.test.cjs.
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

const source = readFileSync(join(__dirname, '../js/chat/logic.js'), 'utf8');
const logic = import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const root = (id, moment, likes = 0, date = id) => ({ id, moment, likes_count: likes, date, text: `#${id}` });

test('episode minute is mm:ss, with hours h:mm:ss', async () => {
  const { fmtMoment } = await logic;
  assert.equal(fmtMoment(0), '00:00');
  assert.equal(fmtMoment(275.9), '04:35');
  assert.equal(fmtMoment(3729), '1:02:09');
  assert.equal(fmtMoment(-5), '00:00');
});

test('reply counts take the right word form', async () => {
  const { plural } = await logic;
  const forms = ['ответ', 'ответа', 'ответов'];
  assert.deepEqual([1, 2, 5, 11, 21, 112].map(n => plural(n, forms)), ['ответ', 'ответа', 'ответов', 'ответов', 'ответ', 'ответов']);
});

test('full date reads like the social network: «2 ноября 2026 в 15:44»', async () => {
  const { fullDate } = await logic;
  assert.equal(fullDate(new Date(2026, 10, 2, 15, 44).getTime() / 1000), '2 ноября 2026 в 15:44');
  assert.equal(fullDate('nope'), '');
});

test('after a refusal the chat waits 5 s, then twice as long up to 60 s; Retry-After wins; success resets', async () => {
  const { Backoff } = await logic;
  const b = new Backoff();
  assert.equal(b.ready(0), true);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(() => b.fail(0)), [5000, 10000, 20000, 40000, 60000, 60000]);
  b.ok();
  assert.equal(b.fail(1000), 5000, 'success starts over from 5 s');
  assert.equal(b.ready(5999), false);
  assert.equal(b.ready(6000), true);
  assert.equal(b.fail(6000, 30), 30000, 'Retry-After from the server wins over its own pause');
  assert.equal(b.ready(35999), false);
  assert.equal(b.ready(36000), true);
});

test('a spoiler is a comment past the current minute, unless blurring is off or the viewer opened it', async () => {
  const { isSpoiler } = await logic;
  assert.equal(isSpoiler(605, 581.4), true, 'below «Сейчас» — blurred');
  assert.equal(isSpoiler(577, 581.4), false, 'already watched');
  assert.equal(isSpoiler(581, 581.4), false, 'the episode reached its minute — the blur comes off by itself');
  assert.equal(isSpoiler('605', 581.4), true, 'a minute kept in data-moment counts the same');
  assert.equal(isSpoiler(605, 581.4, false), false, 'the «Спойлеры» switch shows everything');
  assert.equal(isSpoiler(605, 581.4, true, true), false, 'opened by a tap stays open');
  assert.equal(isSpoiler(null, 10), false);
  assert.equal(isSpoiler('', 10), false, 'a comment without a minute is never a spoiler');
});

test('the chat order is by minute, then id; no duplicates; the now mark goes before the first later comment', async () => {
  const { insertSorted, firstAfter } = await logic;
  const roots = [];
  for (const c of [root(5, 60), root(2, 30), root(9, 60), root(3, 60), root(1, 120)]) insertSorted(roots, c);
  assert.equal(insertSorted(roots, root(3, 60)), false);
  assert.deepEqual(roots.map(c => c.id), [2, 3, 5, 9, 1]);
  assert.equal(firstAfter(roots, 59.5), 1);
  assert.equal(firstAfter(roots, 60), 4);
  assert.equal(firstAfter(roots, 500), 5);
});

test('list windows: 5 minutes around now, 10-minute neighbours, a one-minute step back when dense', async () => {
  const { windowAround, windowBefore, windowAfter } = await logic;
  assert.deepEqual(windowAround(30), [0, 330]);
  assert.deepEqual(windowAround(600), [300, 900]);
  assert.deepEqual(windowBefore(300), [0, 299]);
  assert.deepEqual(windowBefore(900, false), [840, 899]);
  assert.deepEqual(windowAfter(900), [901, 1500]);
});
